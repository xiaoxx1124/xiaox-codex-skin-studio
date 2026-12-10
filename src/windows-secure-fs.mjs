import { execFile as execFileCallback, spawn as spawnCallback } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";

const defaultExecFile = promisify(execFileCallback);

const MAX_BATCH_OPERATIONS = 16;
const MAX_BATCH_INPUT_BYTES = 32 * 1024;
const MAX_BATCH_OUTPUT_BYTES = 256 * 1024;

const ACL_ACTIONS = Object.freeze([
  "protect-directory",
  "protect-file",
  "migrate-directory",
  "migrate-file",
  "verify-directory",
  "verify-file",
]);

const ACL_SCRIPT = String.raw`& {
param([string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
if ([string]::IsNullOrWhiteSpace($PayloadBase64)) { throw 'ACL batch payload is missing' }
try {
  $PayloadJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($PayloadBase64))
} catch {
  throw 'ACL batch payload is not valid base64'
}
$payload = $PayloadJson | ConvertFrom-Json -ErrorAction Stop
if ($null -eq $payload -or $null -eq $payload.operations) { throw 'ACL batch payload is invalid' }
$operations = @($payload.operations)
if ($operations.Count -lt 1 -or $operations.Count -gt 16) { throw 'ACL batch size is out of bounds' }
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$results = New-Object System.Collections.Generic.List[object]
foreach ($entry in $operations) {
  $Action = [string]$entry.action
  $TargetPath = [string]$entry.path
  $isDirectory = $Action.EndsWith('-directory', [System.StringComparison]::Ordinal)
  $protect = $Action.StartsWith('protect-', [System.StringComparison]::Ordinal) -or $Action.StartsWith('migrate-', [System.StringComparison]::Ordinal)
  $migrate = $Action.StartsWith('migrate-', [System.StringComparison]::Ordinal)
  $item = Get-Item -LiteralPath $TargetPath -Force -ErrorAction Stop
  if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'private path is a reparse point'
  }
  if ($isDirectory -ne [bool]$item.PSIsContainer) {
    throw 'private path type mismatch'
  }
  if ($migrate) {
    $beforeAcl = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $TargetPath -ErrorAction Stop
    try {
      $beforeOwnerSid = ([System.Security.Principal.NTAccount]$beforeAcl.Owner).Translate([System.Security.Principal.SecurityIdentifier])
    } catch {
      $beforeOwnerSid = New-Object System.Security.Principal.SecurityIdentifier -ArgumentList ([string]$beforeAcl.Owner)
    }
    if ($beforeOwnerSid.Value -cne $currentSid.Value) {
      throw 'legacy private path is not owned by the current user'
    }
    $trustedWriterSids = @(
      $currentSid.Value,
      'S-1-5-18',
      'S-1-5-32-544'
    )
    $writeMask = [int64](
      [System.Security.AccessControl.FileSystemRights]::WriteData -bor
      [System.Security.AccessControl.FileSystemRights]::CreateFiles -bor
      [System.Security.AccessControl.FileSystemRights]::AppendData -bor
      [System.Security.AccessControl.FileSystemRights]::CreateDirectories -bor
      [System.Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor
      [System.Security.AccessControl.FileSystemRights]::WriteAttributes -bor
      [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
      [System.Security.AccessControl.FileSystemRights]::Delete -bor
      [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
      [System.Security.AccessControl.FileSystemRights]::TakeOwnership -bor
      [System.Security.AccessControl.FileSystemRights]::Modify -bor
      [System.Security.AccessControl.FileSystemRights]::FullControl
    )
    $beforeRules = @($beforeAcl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
    foreach ($beforeRule in $beforeRules) {
      $isUntrustedWriter = $beforeRule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
        $trustedWriterSids -cnotcontains $beforeRule.IdentityReference.Value -and
        (([int64]$beforeRule.FileSystemRights -band $writeMask) -ne 0)
      if ($isUntrustedWriter) {
        throw 'legacy private path grants write access to an untrusted identity'
      }
    }
  }
  if ($protect) {
    $acl = if ($isDirectory) {
      New-Object System.Security.AccessControl.DirectorySecurity
    } else {
      New-Object System.Security.AccessControl.FileSecurity
    }
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($currentSid)
    $rights = [System.Security.AccessControl.FileSystemRights]::FullControl
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    if ($isDirectory) {
      $inheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
      $rule = New-Object System.Security.AccessControl.FileSystemAccessRule -ArgumentList @(
        $currentSid, $rights, $inheritance, [System.Security.AccessControl.PropagationFlags]::None, $allow
      )
    } else {
      $rule = New-Object System.Security.AccessControl.FileSystemAccessRule -ArgumentList @($currentSid, $rights, $allow)
    }
    $acl.AddAccessRule($rule) | Out-Null
    try {
      Microsoft.PowerShell.Security\Set-Acl -LiteralPath $TargetPath -AclObject $acl -ErrorAction Stop
    } catch {
      # 部分账户/会话没有 SeSecurityPrivilege；与 Windows 安装脚本一致，回退 icacls。
      # fallback 必须与 Set-Acl 保持相同的精确 DACL；/grant:r 只替换当前 SID 的 Allow，
      # 并不会清理其他 SID 的显式 Allow 或任何 Deny。只处理本次指定对象，不递归。
      $detail = [string]$_.Exception.Message
      $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
      if (-not (Test-Path -LiteralPath $icacls -PathType Leaf)) {
        throw "Set-Acl failed and icacls is unavailable: $detail"
      }
      $sidText = [string]$currentSid.Value
      # 先保留调用者对指定对象的管理能力，避免移除其原本依赖的组授权后无法继续。
      $grant = if ($isDirectory) { '*{0}:(OI)(CI)F' -f $sidText } else { '*{0}:F' -f $sidText }
      $grantOutput = & $icacls $TargetPath /inheritance:r /grant:r $grant 2>&1
      if ($LASTEXITCODE -ne 0) {
        throw ("Set-Acl failed and icacls grant failed: {0}; icacls: {1}" -f $detail, (($grantOutput | ForEach-Object { [string]$_ }) -join ' '))
      }
      $fallbackAcl = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $TargetPath -ErrorAction Stop
      $explicitRules = @($fallbackAcl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))
      $removeGrantSids = New-Object 'System.Collections.Generic.HashSet[string]'
      $removeDenySids = New-Object 'System.Collections.Generic.HashSet[string]'
      foreach ($explicitRule in $explicitRules) {
        $explicitSid = [string]$explicitRule.IdentityReference.Value
        if ($explicitRule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Deny) {
          # 当前 SID 的 Deny 也必须去掉，否则 FullControl Allow 仍会被拒绝项覆盖。
          $null = $removeDenySids.Add($explicitSid)
        } elseif ($explicitSid -cne $sidText) {
          $null = $removeGrantSids.Add($explicitSid)
        }
      }
      # 在关闭继承后，先移除额外显式授权，再清除剩余 Deny。
      # 这样移除拒绝项时，不会给其他身份留下可重新生效的授权。
      foreach ($removeSid in $removeGrantSids) {
        $removeOutput = & $icacls $TargetPath /remove:g ('*{0}' -f $removeSid) 2>&1
        if ($LASTEXITCODE -ne 0) {
          throw ("Set-Acl failed and icacls remove grant failed: {0}; icacls: {1}" -f $detail, (($removeOutput | ForEach-Object { [string]$_ }) -join ' '))
        }
      }
      foreach ($removeSid in $removeDenySids) {
        $removeOutput = & $icacls $TargetPath /remove:d ('*{0}' -f $removeSid) 2>&1
        if ($LASTEXITCODE -ne 0) {
          throw ("Set-Acl failed and icacls remove deny failed: {0}; icacls: {1}" -f $detail, (($removeOutput | ForEach-Object { [string]$_ }) -join ' '))
        }
      }
      $ownerOutput = & $icacls $TargetPath /setowner ('*{0}' -f $sidText) 2>&1
      if ($LASTEXITCODE -ne 0) {
        throw ("Set-Acl failed and icacls setowner failed: {0}; icacls: {1}" -f $detail, (($ownerOutput | ForEach-Object { [string]$_ }) -join ' '))
      }
    }
  }
  $observed = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $TargetPath -ErrorAction Stop
  try {
    $ownerSid = ([System.Security.Principal.NTAccount]$observed.Owner).Translate([System.Security.Principal.SecurityIdentifier])
  } catch {
    $ownerSid = New-Object System.Security.Principal.SecurityIdentifier -ArgumentList ([string]$observed.Owner)
  }
  $rules = @($observed.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))
  $private = $observed.AreAccessRulesProtected -and $ownerSid.Value -ceq $currentSid.Value -and $rules.Count -eq 1
  if ($private) {
    $rule = $rules[0]
    $private = $rule.IdentityReference.Value -ceq $currentSid.Value -and
      $rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and
      (($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::FullControl) -eq [System.Security.AccessControl.FileSystemRights]::FullControl)
    if ($isDirectory) {
      $requiredInheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
      $private = $private -and $rule.InheritanceFlags -eq $requiredInheritance -and $rule.PropagationFlags -eq [System.Security.AccessControl.PropagationFlags]::None
    } else {
      $private = $private -and $rule.InheritanceFlags -eq [System.Security.AccessControl.InheritanceFlags]::None
    }
  }
  if (-not $private) { throw 'private path ACL is not exact current-user only' }
  $results.Add([pscustomobject][ordered]@{
    schemaVersion = 1
    action = $Action
    path = $TargetPath
    ownerSid = $ownerSid.Value
    private = $true
  }) | Out-Null
}
$result = [pscustomobject][ordered]@{
  schemaVersion = 1
  results = $results
}
[Console]::Out.Write((ConvertTo-Json -InputObject $result -Compress -Depth 6))
}`;

const ACL_WORKER_SCRIPT = String.raw`& {
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$BatchScriptBase64 = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($BatchScriptBase64)) { throw 'ACL worker script is missing' }
try {
  $batchText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($BatchScriptBase64))
  $batchText = $batchText.Trim()
  if (-not $batchText.StartsWith('& {', [System.StringComparison]::Ordinal) -or
      -not $batchText.EndsWith('}', [System.StringComparison]::Ordinal)) {
    throw 'ACL worker batch wrapper is invalid'
  }
  $bodyLength = $batchText.Length - 4
  if ($bodyLength -lt 1) { throw 'ACL worker batch body is empty' }
  $batchBody = $batchText.Substring(3, $bodyLength).Trim()
  $batch = [scriptblock]::Create($batchBody)
} catch {
  throw 'ACL worker script is invalid'
}
[Console]::Out.WriteLine('{"schemaVersion":1,"ok":true,"ready":true}')
[Console]::Out.Flush()
while (($payload = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($payload)) { continue }
  try {
    & $batch $payload
    [Console]::Out.WriteLine()
    [Console]::Out.Flush()
  } catch {
    $message = [string]$_.Exception.Message
    $failure = [pscustomobject][ordered]@{
      schemaVersion = 1
      ok = $false
      error = if ($message.Length -gt 2048) { $message.Substring(0, 2048) } else { $message }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $failure -Compress))
    [Console]::Out.Flush()
  }
}
}`;

function canonicalWindowsPath(value, label) {
  if (
    typeof value !== "string" ||
    !win32.isAbsolute(value) ||
    win32.normalize(value) !== value ||
    value.includes("\0") ||
    /[\r\n]/.test(value)
  ) {
    throw new Error(`${label} must be a canonical absolute Windows path`);
  }
  return value;
}

export function trustedWindowsPowerShellPath(env = process.env) {
  const systemRoot = env.SystemRoot;
  canonicalWindowsPath(systemRoot, "Windows SystemRoot");
  return win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export function isolatedWindowsPowerShellEnvironment(env = process.env) {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new TypeError("Windows PowerShell environment must be an object");
  }
  return Object.freeze(Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toLowerCase() !== "psmodulepath"),
  ));
}

function exactAclResult(value, { action, path }) {
  const expectedKeys = ["action", "ownerSid", "path", "private", "schemaVersion"];
  const mismatches = [];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    mismatches.push("document");
  } else {
    if (Object.keys(value).sort().join("\0") !== expectedKeys.sort().join("\0")) mismatches.push("keys");
    if (value.schemaVersion !== 1) mismatches.push("schemaVersion");
    if (value.action !== action) mismatches.push("action");
    if (value.private !== true) mismatches.push("private");
    if (typeof value.ownerSid !== "string" || !/^S-1-(?:\d+-)+\d+$/.test(value.ownerSid)) {
      mismatches.push("ownerSid");
    }
    if (typeof value.path !== "string" || value.path.toLowerCase() !== path.toLowerCase()) {
      mismatches.push("path");
    }
  }
  if (mismatches.length > 0) {
    throw new Error(`Windows private ACL verifier returned an invalid result: ${mismatches.join(",")}`);
  }
  return value;
}

function normalizeBatchOperations(operations) {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error("Windows ACL batch requires one or more operations");
  }
  if (operations.length > MAX_BATCH_OPERATIONS) {
    throw new Error(`Windows ACL batch supports at most ${MAX_BATCH_OPERATIONS} operations`);
  }
  return operations.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Windows ACL batch operation ${index} is invalid`);
    }
    const keys = Object.keys(entry).sort();
    if (keys.length !== 2 || keys[0] !== "action" || keys[1] !== "path") {
      throw new Error(`Windows ACL batch operation ${index} has invalid keys`);
    }
    if (!ACL_ACTIONS.includes(entry.action)) {
      throw new Error(`Windows ACL batch operation ${index} has unsupported action`);
    }
    return {
      action: entry.action,
      path: canonicalWindowsPath(entry.path, `Windows ACL batch path[${index}]`),
    };
  });
}

function prepareBatch(operations) {
  const normalized = normalizeBatchOperations(operations);
  const payload = JSON.stringify({ schemaVersion: 1, operations: normalized });
  if (Buffer.byteLength(payload, "utf8") > MAX_BATCH_INPUT_BYTES) {
    throw new Error("Windows ACL batch payload exceeds the input bound");
  }
  return {
    normalized,
    // Base64 避免 PowerShell -Command 把 JSON 花括号/引号解析进脚本本体。
    payloadBase64: Buffer.from(payload, "utf8").toString("base64"),
  };
}

function parseBatchResult(stdout, normalized) {
  let value;
  try {
    value = JSON.parse(String(stdout));
  } catch (cause) {
    throw new Error("Windows private ACL verifier stdout is not one JSON document", { cause });
  }
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.results) ||
    value.results.length !== normalized.length
  ) {
    throw new Error("Windows private ACL verifier returned an invalid batch result");
  }
  return value.results.map((entry, index) => exactAclResult(entry, normalized[index]));
}

function createPersistentAclBatch({
  powershellPath,
  childEnv,
  spawnImpl,
  timeoutMs = 15_000,
}) {
  const batchScriptBase64 = Buffer.from(ACL_SCRIPT, "utf8").toString("base64");
  let worker = null;
  let queue = Promise.resolve();
  let closed = false;

  function reference(stream) {
    if (stream && typeof stream.ref === "function") stream.ref();
  }

  function unreference(stream) {
    if (stream && typeof stream.unref === "function") stream.unref();
  }

  function unrefWorker(state) {
    if (state.child && typeof state.child.unref === "function") state.child.unref();
    for (const stream of [state.child?.stdin, state.child?.stdout, state.child?.stderr]) {
      unreference(stream);
    }
  }

  function refWorker(state) {
    if (state.child && typeof state.child.ref === "function") state.child.ref();
    for (const stream of [state.child?.stdin, state.child?.stdout, state.child?.stderr]) {
      reference(stream);
    }
  }

  function terminate(state, error) {
    if (state.closed) return;
    state.closed = true;
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (worker === state) worker = null;
    try {
      if (state.child && !state.child.killed) state.child.kill();
    } catch {
      // A failed helper must not prevent the original ACL failure from surfacing.
    }
    const pending = state.pending;
    state.pending = null;
    pending?.reject(error);
  }

  function startWorker() {
    if (closed) throw new Error("Windows private ACL batch was closed");
    const child = spawnImpl(powershellPath, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-WindowStyle",
      "Hidden",
      "-Command",
      ACL_WORKER_SCRIPT,
    ], {
      env: childEnv,
      windowsHide: true,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (!child || !child.stdin || !child.stdout || !child.stderr) {
      throw new Error("Windows private ACL worker could not be started");
    }
    const state = {
      child,
      closed: false,
      ready: false,
      pending: null,
      stdout: "",
      stderr: "",
      timer: null,
    };
    const armTimer = (milliseconds, message) => {
      if (state.timer !== null) clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        terminate(state, new Error(message));
      }, milliseconds);
    };
    armTimer(
      Math.min(timeoutMs, 5_000),
      `Windows private ACL worker initialization timed out after ${Math.min(timeoutMs, 5_000)}ms`,
    );
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (state.closed) return;
      state.stdout += chunk;
      if (state.stdout.length > MAX_BATCH_OUTPUT_BYTES) {
        terminate(state, new Error("Windows private ACL worker output exceeds the bound"));
        return;
      }
      let newline;
      while ((newline = state.stdout.indexOf("\n")) >= 0) {
        const line = state.stdout.slice(0, newline).trim();
        state.stdout = state.stdout.slice(newline + 1);
        if (line.length === 0) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch (cause) {
          terminate(state, new Error("Windows private ACL worker returned invalid JSON", { cause }));
          return;
        }
        if (parsed?.schemaVersion === 1 && parsed.ok === true && parsed.ready === true
          && Object.keys(parsed).sort().join("\0") === ["ok", "ready", "schemaVersion"].sort().join("\0")) {
          if (state.ready) {
            terminate(state, new Error("Windows private ACL worker returned an invalid ready signal"));
            return;
          }
          state.ready = true;
          if (state.pending === null) {
            if (state.timer !== null) {
              clearTimeout(state.timer);
              state.timer = null;
            }
          } else {
            armTimer(timeoutMs, `Windows private ACL worker timed out after ${timeoutMs}ms`);
          }
          continue;
        }
        const pending = state.pending;
        if (pending === null) {
          terminate(state, new Error("Windows private ACL worker returned an unsolicited result"));
          return;
        }
        state.pending = null;
        if (state.timer !== null) {
          clearTimeout(state.timer);
          state.timer = null;
        }
        try {
          if (parsed?.schemaVersion === 1 && parsed.ok === false && typeof parsed.error === "string") {
            throw new Error(`Windows private ACL worker failed: ${parsed.error.slice(0, 2048)}`);
          }
          pending.resolve(parseBatchResult(line, pending.normalized));
        } catch (error) {
          pending.reject(error);
        }
        unrefWorker(state);
        if (state.pending === null && state.stdout.length > MAX_BATCH_OUTPUT_BYTES) {
          terminate(state, new Error("Windows private ACL worker output exceeds the bound"));
        }
        return;
      }
    });
    child.stderr.on("data", (chunk) => {
      if (state.closed) return;
      state.stderr = (state.stderr + chunk).slice(-8192);
    });
    child.stdin.on("error", (error) => {
      terminate(state, new Error("Windows private ACL worker input failed", { cause: error }));
    });
    child.on("error", (error) => {
      terminate(state, new Error("Windows private ACL worker failed to start", { cause: error }));
    });
    child.on("exit", (code, signal) => {
      if (state.closed) return;
      const detail = state.stderr.trim();
      terminate(
        state,
        new Error(
          `Windows private ACL worker exited unexpectedly (${code ?? signal ?? "unknown"})`
          + (detail ? `: ${detail.slice(0, 2048)}` : ""),
        ),
      );
    });
    child.stdin.write(`${batchScriptBase64}\n`, "utf8", (error) => {
      if (error) terminate(state, new Error("Windows private ACL worker initialization failed", { cause: error }));
    });
    unrefWorker(state);
    worker = state;
    return state;
  }

  function request(normalized, payloadBase64) {
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error("Windows private ACL batch was closed"));
        return;
      }
      let state;
      try {
        state = worker ?? startWorker();
      } catch (error) {
        reject(error);
        return;
      }
      if (state.pending !== null || state.closed) {
        reject(new Error("Windows private ACL worker already has an active request"));
        return;
      }
      state.pending = { resolve, reject, normalized };
      refWorker(state);
      if (state.ready) {
        if (state.timer !== null) clearTimeout(state.timer);
        state.timer = setTimeout(() => {
          terminate(state, new Error(`Windows private ACL worker timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      state.child.stdin.write(`${payloadBase64}\n`, "utf8", (error) => {
        if (error) terminate(state, new Error("Windows private ACL worker write failed", { cause: error }));
      });
    });
  }

  return {
    batch(operations) {
      const { normalized, payloadBase64 } = prepareBatch(operations);
      if (closed) return Promise.reject(new Error("Windows private ACL batch was closed"));
      const work = queue.catch(() => {}).then(() => {
        if (closed) throw new Error("Windows private ACL batch was closed");
        return request(normalized, payloadBase64);
      });
      queue = work;
      return work;
    },
    async close() {
      if (closed) {
        await queue.catch(() => {});
        return;
      }
      closed = true;
      if (worker !== null) {
        terminate(worker, new Error("Windows private ACL batch was closed"));
      }
      await queue.catch(() => {});
    },
  };
}

export function createWindowsSecurityAdapter({
  execFileImpl = defaultExecFile,
  spawnImpl = spawnCallback,
  env = process.env,
  powershellPath = trustedWindowsPowerShellPath(env),
  persistent = execFileImpl === defaultExecFile,
} = {}) {
  canonicalWindowsPath(powershellPath, "trusted Windows PowerShell path");
  const childEnv = isolatedWindowsPowerShellEnvironment(env);
  const persistentBatch = persistent ? createPersistentAclBatch({
    powershellPath,
    childEnv,
    spawnImpl,
  }) : null;
  const oneShotBatch = async ({ normalized, payloadBase64 }) => {
    const { stdout, stderr = "" } = await execFileImpl(powershellPath, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-WindowStyle",
      "Hidden",
      "-Command",
      ACL_SCRIPT,
      payloadBase64,
    ], {
      env: childEnv,
      timeout: 15_000,
      maxBuffer: MAX_BATCH_OUTPUT_BYTES,
      windowsHide: true,
      shell: false,
    });
    if (String(stderr).trim().length !== 0) {
      throw new Error("Windows private ACL verifier wrote unexpected stderr");
    }
    return parseBatchResult(stdout, normalized);
  };
  const batch = (operations) => {
    const prepared = prepareBatch(operations);
    return persistentBatch ? persistentBatch.batch(prepared.normalized) : oneShotBatch(prepared);
  };
  const run = async (action, path) => {
    const [result] = await batch([{ action, path }]);
    return result;
  };
  return Object.freeze({
    batch,
    close: persistentBatch ? persistentBatch.close : async () => {},
    protectDirectory: (path) => run("protect-directory", path),
    protectFile: (path) => run("protect-file", path),
    migrateDirectory: (path) => run("migrate-directory", path),
    migrateFile: (path) => run("migrate-file", path),
    verifyDirectory: (path) => run("verify-directory", path),
    verifyFile: (path) => run("verify-file", path),
  });
}

let defaultAdapter;

export function windowsSecurityAdapter() {
  defaultAdapter ??= createWindowsSecurityAdapter();
  return defaultAdapter;
}

export const windowsAclPowerShellScript = ACL_SCRIPT;
export const WINDOWS_ACL_ACTIONS = ACL_ACTIONS;
export const WINDOWS_ACL_MAX_BATCH_OPERATIONS = MAX_BATCH_OPERATIONS;
