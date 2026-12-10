// Serialized into the existing theme center; no new framework or window.
export function mountStudioPanel({ document, container, control, signal, listen, later, assertCurrent, installTheme, updateUrls }) {
  const element = (tag, text, role) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (role) node.dataset.heigeRole = role;
    return node;
  };
  const button = (text, click) => {
    const node = element("button", text);
    node.type = "button";
    listen(node, "click", click);
    return node;
  };
  const disclosure = (title, role) => {
    const details = element("details", undefined, role);
    details.append(element("summary", title));
    container.append(details);
    return details;
  };
  const updates = disclosure("软件更新管理", "managed-updates");
  const policyText = element("p", "展开后读取管理器状态；默认暂停自动检查。", "update-policy-state");
  policyText.setAttribute("aria-live", "polite");
  const scope = element("p", "自动检查开关控制 Xiaox 的定时检查。客户端独立更新器是否已阻止，请查看各产品的接管状态；忽略提醒和固定版本不会替代更新阻断。接管状态反映最近一次系统验证，更新器或系统环境变化后请重新检查。", "studio-note");
  const interval = element("select", undefined, "update-interval");
  interval.setAttribute("aria-label", "自动检查间隔");
  for (const minutes of [15, 30, 60, 180, 360, 1440]) {
    const option = element("option", minutes < 60 ? minutes + " 分钟" : minutes / 60 + " 小时");
    option.value = String(minutes);
    interval.append(option);
  }
  interval.value = "60";
  const updateError = element("p", "", "studio-error");
  updateError.setAttribute("role", "alert");
  const cards = element("div", undefined, "update-targets");
  const taskText = element("p", "", "update-task");
  taskText.setAttribute("aria-live", "polite");
  let state = null;
  let lastRevision = -1;
  let policyBusy = false;
  let pollPending = false;
  const pendingTargets = new Set();
  const selectedVersions = new Map();
  const importDrafts = new Map();
  const importFeedback = new Map();
  const request = async (action, params = {}) => {
    assertCurrent();
    if (!control?.available) throw new Error("此宿主未启用安全控制通道，请从 Codex 内的 Xiaox Codex Skin Studio 管理；未放行 Origin: null。");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, action === "update-stage" ? 17 * 60000 : ["update-takeover", "update-import"].includes(action) ? 180000 : 58000);
    try {
      const response = await fetch(control.endpoint.replace(/\/v1\/persistence$/, "/v1/studio"), {
        method: "POST", credentials: "omit", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-HeiGe-Control-Token": control.token },
        body: JSON.stringify({ action, params }),
      });
      const body = await response.json();
      assertCurrent();
      if (!response.ok || body.ok !== true) throw new Error(body.message || "操作失败，请重试");
      return body.result;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
  };
  const showError = (node, error) => { if (!signal.aborted) node.textContent = error?.message || "操作失败，请重试"; };
  const labels = { "codex-desktop": "Codex 桌面端", "codex-cli": "Codex CLI", workbuddy: "WorkBuddy" };
  const statuses = { unchecked: "未检查", checking: "检查中…", manual: "请到官方渠道检查", latest: "已是最新", "update-available": "有可用更新", ignored: "已忽略此版本", pinned: "已固定版本", drift: "版本偏离固定值", error: "检查失败" };
  const compareVersions = (left, right) => {
    if (left === right) return 0;
    if (!/^\d+(?:\.\d+){1,3}$/.test(left || "") || !/^\d+(?:\.\d+){1,3}$/.test(right || "")) return null;
    const a = left.split(".").map(Number), b = right.split(".").map(Number);
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
      if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) < (b[index] || 0) ? -1 : 1;
    }
    return 0;
  };
  const perform = async (target, action, params, onSuccess) => {
    if (pendingTargets.has(target)) return;
    pendingTargets.add(target);
    const card = [...cards.children].find((node) => node.dataset.target === target);
    card?.setAttribute("aria-busy", "true");
    for (const node of card?.querySelectorAll("button, select, input") || []) node.disabled = true;
    try {
      const next = await request(action, params);
      pendingTargets.delete(target);
      render(next);
      if (onSuccess) { onSuccess(); render(state); }
    } catch (error) {
      pendingTargets.delete(target);
      if (!signal.aborted && state) {
        if (["update-takeover", "update-stage", "update-import"].includes(action)) {
          try { render(await request("update-status")); }
          catch { render(state); }
        } else render(state);
      }
      showError(updateError, error);
    }
  };
  const addConfirmation = (actions, card, { label, text, confirmLabel, role, action, disabled = false }) => {
    const area = element("div", undefined, "studio-confirmation");
    area.hidden = true;
    area.setAttribute("role", "group");
    area.setAttribute("aria-label", label + "确认");
    const open = button(label, () => { area.hidden = false; confirm.focus(); });
    open.disabled = disabled;
    if (role) open.dataset.heigeRole = role;
    const confirm = button(confirmLabel, action);
    if (role) confirm.dataset.heigeRole = role + "-confirm";
    const cancel = button("取消", () => { area.hidden = true; open.focus(); });
    area.append(element("p", text), confirm, cancel);
    actions.append(open);
    card.append(area);
  };
  const render = (next) => {
    assertCurrent();
    if (!next?.policy || !Array.isArray(next.targets)) throw new Error("更新状态响应无效");
    if (Number.isSafeInteger(next.revision)) {
      if (next.revision < lastRevision) return;
      lastRevision = next.revision;
    }
    state = next;
    const paused = next.policy.paused !== false || !!next.policyError;
    policyText.textContent = paused ? "已暂停自动检查 · 手动检查仍可用" : "自动检查已启用 · 安装始终需要你确认";
    if (next.nextCheckAt) policyText.textContent += " · 下次 " + new Date(next.nextCheckAt).toLocaleString();
    pause.textContent = paused ? "恢复自动检查" : "暂停自动检查";
    pause.setAttribute("aria-pressed", String(paused));
    pause.disabled = policyBusy;
    interval.value = String(next.policy.intervalMinutes);
    updateError.textContent = next.policyError || "";
    cards.replaceChildren();
    for (const target of next.targets) {
      const card = element("article", undefined, "update-target");
      card.dataset.target = target.id;
      const heading = element("strong", labels[target.id] || target.id);
      const status = element("span", statuses[target.status] || "状态未知", "studio-badge");
      const versions = element("p", "本机 " + (target.currentVersion || "未检测到") + " → 最新 " + (target.latestVersion || "待官方确认"));
      const metadata = element("p", "渠道：" + (target.channel || "待识别") + (target.checkedAt ? " · 检查于 " + new Date(target.checkedAt).toLocaleString() : ""), "studio-note");
      const actions = element("div", undefined, "studio-actions");
      const check = button("手动检查", async () => {
        check.disabled = true;
        check.textContent = "检查中…";
        try { render(await request("update-check", { target: target.id })); }
        catch (error) { showError(updateError, error); }
        finally { if (check.isConnected) { check.disabled = false; check.textContent = "手动检查"; } }
      });
      check.disabled = target.status === "checking";
      const official = element("a", "官方更新入口");
      official.href = updateUrls[target.id];
      official.target = "_blank";
      official.rel = "noopener noreferrer";
      actions.append(check, official);
      const taskRunning = next.installTask?.status === "running";
      const protection = target.protection;
      const protectionActive = protection?.active === true;
      const restoring = protectionActive || protection?.owned === true;
      const protectionKnown = (protection?.supported === true || restoring) && typeof protection?.scope === "string";
      const externallyOwned = protectionActive && protection?.owned === false;
      const protectionText = protectionActive ? externallyOwned ? "自动更新已受现有系统策略阻止（非本工具设置）" : "已接管 · 客户端自动更新已阻止" : "未接管客户端自动更新";
      const protectionState = element("p", protectionText, "update-protection-state");
      const protectionReason = protection?.reason || (!protection ? "先手动检查以探测接管能力。" : protection.supported !== true ? "当前安装渠道尚不支持强制接管。" : "接管后由你决定何时安装更新。");
      card.append(protectionState, element("p", protectionReason, "studio-note"));
      const scopeDetails = protection?.scope === "all-store-apps" ? "影响所有 Microsoft Store 应用的自动更新。" : protection?.details || "";
      const elevationDetails = protection?.requiresElevation ? "此操作需要 Windows 管理员权限，会请求 UAC 确认。" : "";
      if (scopeDetails || elevationDetails) card.append(element("p", scopeDetails + elevationDetails, "update-takeover-scope"));
      addConfirmation(actions, card, {
        label: externallyOwned ? "现有系统策略（非本工具设置）" : protectionActive ? "解除更新接管" : restoring ? "恢复接管前设置" : "接管并阻止自动更新",
        text: (restoring ? "将从备份恢复 " + labels[target.id] + " 接管前的设置；发现外部改动时会拒绝覆盖。固定版本和忽略提醒设置会继续保留。" : "将对 " + labels[target.id] + " 应用当前安装渠道支持的自动更新阻断。接管成功后，你仍可从管理器手动选择版本安装。") + scopeDetails + elevationDetails,
        confirmLabel: restoring ? "确认解除接管" : "确认接管更新",
        role: "update-takeover",
        disabled: !protectionKnown || externallyOwned || taskRunning,
        action: () => perform(target.id, "update-takeover", { target: target.id, enabled: !restoring, confirmed: true, acknowledgedScope: protection.scope }),
      });
      const pin = button(target.pinnedVersion ? "解除版本固定" : "固定当前版本", () => perform(target.id, "update-pin", { target: target.id, version: target.pinnedVersion ? null : target.currentVersion }));
      pin.dataset.heigeRole = "update-pin";
      pin.disabled = (!target.pinnedVersion && !target.currentVersion) || taskRunning;
      actions.append(pin);
      if (target.pinnedVersion) card.append(element("p", "管理器固定版本：" + target.pinnedVersion + "。安装其他版本前请先解除固定；客户端更新阻断状态见上方。", "update-pinned-version"));
      const ignoredVersions = Array.isArray(target.ignoredVersions) ? target.ignoredVersions : [];
      if (target.latestVersion && target.latestVersion !== target.currentVersion) {
        const ignored = ignoredVersions.includes(target.latestVersion);
        const ignore = button(ignored ? "恢复此版本提醒" : "忽略此版本", () => perform(target.id, "update-ignore", { target: target.id, version: target.latestVersion, ignored: !ignored }));
        ignore.dataset.heigeRole = "update-ignore";
        ignore.disabled = taskRunning;
        actions.append(ignore);
      }
      if (ignoredVersions.length) {
        const ignoredList = element("details", undefined, "update-ignored-versions");
        ignoredList.append(element("summary", "已忽略版本（" + ignoredVersions.length + "）"));
        for (const version of ignoredVersions) {
          const restore = button("恢复 " + version + " 的提醒", () => perform(target.id, "update-ignore", { target: target.id, version, ignored: false }));
          restore.disabled = taskRunning;
          ignoredList.append(restore);
        }
        card.append(ignoredList);
      }
      if (target.id === "codex-cli" && target.status === "update-available" && !target.pinnedVersion && !ignoredVersions.includes(target.latestVersion) && !taskRunning) {
        const confirmArea = element("div", undefined, "studio-confirmation");
        confirmArea.hidden = true;
        const install = button("更新 CLI", () => { confirmArea.hidden = false; });
        const confirm = button("确认本次更新", async () => {
          confirm.disabled = true;
          try { render(await request("update-cli-install", { version: target.latestVersion, confirmed: true })); }
          catch (error) { showError(updateError, error); confirm.disabled = false; }
        });
        confirmArea.append(element("p", "将从 npm 官方源将全局 @openai/codex 从 " + target.currentVersion + " 更新到 " + target.latestVersion + "。保留全局暂停状态，不重启客户端。安装期间请勿关闭管理器。"), confirm, button("取消", () => { confirmArea.hidden = true; }));
        actions.append(install);
        card.append(confirmArea);
      }
      const loadVersions = button(target.catalog ? "刷新可选版本" : "选择版本 / 升级或降级", () => perform(target.id, "update-versions", { target: target.id }));
      loadVersions.dataset.heigeRole = "update-load-versions";
      loadVersions.disabled = taskRunning;
      actions.append(loadVersions);
      if (target.catalog) {
        const catalog = target.catalog;
        if (!catalog.supported) {
          card.append(element("p", catalog.reason || "当前安装渠道暂未提供可验证的版本安装目录。", "update-catalog-note"));
        } else {
          const entries = Array.isArray(catalog.versions) ? catalog.versions : [];
          const chooser = element("div", undefined, "update-version-picker");
          const select = element("select", undefined, "update-version-select");
          select.setAttribute("aria-label", (labels[target.id] || target.id) + " 目标版本");
          select.style.maxWidth = "100%";
          for (const entry of entries) {
            const option = element("option", entry.version + (entry.version === target.currentVersion ? " · 当前版本" : "") + (ignoredVersions.includes(entry.version) ? " · 已忽略提醒" : "") + (entry.downloadable === true && entry.installable !== true ? " · 可下载校验" : "") + " · " + (entry.channel || catalog.channel || target.channel || "官方渠道"));
            option.value = entry.version;
            option.disabled = entry.installable !== true && entry.downloadable !== true;
            select.append(option);
          }
          const preferred = target.pinnedVersion || selectedVersions.get(target.id) || catalog.latestVersion;
          select.value = entries.some((entry) => entry.version === preferred) ? preferred : (entries.find((entry) => entry.installable === true || entry.downloadable === true)?.version || "");
          const download = button("下载并校验官方安装包", () => perform(target.id, "update-stage", { target: target.id, version: select.value }));
          download.dataset.heigeRole = "update-stage-version";
          const downloadNote = element("p", "下载安装包后会核对官方摘要、签名和产品版本，再加入目录；此操作不会运行安装。下载期间请保持管理器打开。", "studio-note");
          const area = element("div", undefined, "studio-confirmation");
          area.hidden = true;
          area.setAttribute("role", "group");
          area.setAttribute("aria-label", (labels[target.id] || target.id) + " 版本安装确认");
          const description = element("p");
          const unknownLabel = element("label");
          const unknownAllowance = element("input", undefined, "update-allow-downgrade");
          unknownAllowance.type = "checkbox";
          unknownAllowance.style.cssText = "min-width:0;min-height:0;width:auto;padding:0;flex:none;margin:0 6px 0 0";
          unknownLabel.append(unknownAllowance, document.createTextNode("我确认允许降级"));
          unknownLabel.hidden = true;
          let selection = null;
          const install = button("安装所选版本", () => {
            const entry = entries.find((item) => item.version === select.value && item.installable === true);
            if (!entry || (target.pinnedVersion && entry.version !== target.pinnedVersion)) return;
            const direction = compareVersions(entry.version, target.currentVersion);
            selection = { version: entry.version, downgrade: direction === -1, unknown: direction === null };
            const source = entry.channel || catalog.channel || target.channel || "目录指定渠道";
            description.textContent = "将把 " + (labels[target.id] || target.id) + " 从 " + (target.currentVersion || "未检测到") + " 安装至 " + entry.version + "，来源：" + source + "。" + (selection.downgrade ? "这是降级操作；较新版本的数据可能无法被旧版本读取，请先备份需要保留的数据。" : selection.unknown ? "当前版本顺序无法确认；如需允许降级，请勾选确认。" : entry.version === target.currentVersion ? "这会重新安装当前版本。" : "安装需要你的本次确认。 ") + (target.id !== "codex-cli" ? "请先手动退出 " + (labels[target.id] || target.id) + "；客户端仍在运行时会拒绝安装，管理器不会强制结束它。" : "");
            unknownAllowance.checked = false;
            unknownLabel.hidden = !selection.unknown;
            confirm.textContent = selection.downgrade ? "确认降级到 " + entry.version : "确认安装 " + entry.version;
            area.hidden = false;
            confirm.focus();
          });
          install.dataset.heigeRole = "update-install-version";
          const confirm = button("确认安装", () => {
            if (!selection || selection.version !== select.value) return;
            void perform(target.id, "update-install", { target: target.id, version: selection.version, confirmed: true, allowDowngrade: selection.downgrade || (selection.unknown && unknownAllowance.checked) });
          });
          confirm.dataset.heigeRole = "update-install-version-confirm";
          const syncSelection = () => {
            selectedVersions.set(target.id, select.value);
            const entry = entries.find((item) => item.version === select.value);
            install.disabled = taskRunning || !entry || entry.installable !== true || (!!target.pinnedVersion && select.value !== target.pinnedVersion);
            download.hidden = downloadNote.hidden = !entry || entry.downloadable !== true || entry.installable === true;
            download.disabled = taskRunning || !entry || entry.downloadable !== true;
            area.hidden = true;
            selection = null;
          };
          listen(select, "change", syncSelection);
          syncSelection();
          select.disabled = taskRunning || !entries.length;
          area.append(description, unknownLabel, confirm, button("取消", () => { area.hidden = true; install.focus(); }));
          chooser.append(select, download, downloadNote, install, area);
          if (!entries.length) chooser.append(element("p", "没有可安装的版本。", "studio-note"));
          if (target.pinnedVersion) chooser.append(element("p", "已固定 " + target.pinnedVersion + "；选择其他版本时安装按钮不可用。", "studio-note"));
          card.append(chooser);
        }
      }
      if (target.id !== "codex-cli") {
        const importer = element("details", undefined, "update-import");
        importer.append(element("summary", "导入已下载的官方安装包"));
        importer.append(element("p", (target.id === "codex-desktop" ? "Codex 支持官方 .msix / .appx 安装包。" : "WorkBuddy 支持已签名的官方 .exe 安装器。") + "导入会校验签名、产品身份和实际版本，校验通过后加入可选版本目录；导入不会运行安装包。", "studio-note"));
        const draft = importDrafts.get(target.id);
        importer.open = draft?.open === true;
        const pathLabel = element("label", "安装包完整路径");
        const path = element("input", undefined, "update-import-path");
        path.type = "text";
        path.maxLength = 2048;
        path.autocomplete = "off";
        path.spellcheck = false;
        path.placeholder = target.id === "codex-desktop" ? "C:\\Downloads\\Codex.msix" : "C:\\Downloads\\WorkBuddy-setup.exe";
        path.setAttribute("aria-label", (labels[target.id] || target.id) + " 安装包完整路径");
        path.style.cssText = "display:block;width:100%;max-width:100%;min-width:0;box-sizing:border-box";
        path.value = draft?.path || "";
        pathLabel.append(path);
        const versionLabel = element("label", "安装包目标版本");
        const version = element("input", undefined, "update-import-version");
        version.type = "text";
        version.maxLength = 64;
        version.autocomplete = "off";
        version.spellcheck = false;
        version.placeholder = target.id === "codex-desktop" ? "例如 26.1111.2228.0" : "例如 5.11.3";
        version.setAttribute("aria-label", (labels[target.id] || target.id) + " 安装包目标版本");
        version.style.cssText = "display:block;width:100%;max-width:100%;min-width:0;box-sizing:border-box";
        version.value = draft?.version || "";
        versionLabel.append(version);
        const importError = element("p", "", "studio-error");
        importError.setAttribute("role", "alert");
        const rememberDraft = () => { if (importer.isConnected) importDrafts.set(target.id, { path: path.value, version: version.value, open: importer.open }); };
        listen(path, "input", rememberDraft);
        listen(version, "input", rememberDraft);
        listen(importer, "toggle", rememberDraft);
        const importPackage = button("校验并加入版本目录", () => {
          importFeedback.delete(target.id);
          card.querySelector('[data-heige-role="update-import-result"]')?.remove();
          const packagePath = path.value.trim().replace(/^"(.*)"$/, "$1");
          const packageVersion = version.value.trim();
          if (!/^[a-z]:[\\/]/i.test(packagePath) || packagePath.length > 2048 || !packageVersion || packageVersion.length > 64) {
            importError.textContent = "请填写本机安装包的完整路径和目标版本；路径最多 2048 个字符，版本最多 64 个字符。";
            return;
          }
          const extension = target.id === "codex-desktop" ? /\.(?:msix|appx)$/i : /\.exe$/i;
          if (!extension.test(packagePath)) {
            importError.textContent = target.id === "codex-desktop" ? "请选择官方 .msix 或 .appx 安装包。" : "请选择已签名的官方 .exe 安装器。";
            return;
          }
          rememberDraft();
          void perform(target.id, "update-import", { target: target.id, path: packagePath, version: packageVersion }, () => {
            importDrafts.delete(target.id);
            importFeedback.set(target.id, "校验通过，安装包已加入可选版本目录；尚未运行安装。请选择目标版本并确认后再安装。");
          });
        });
        importPackage.dataset.heigeRole = "update-import-submit";
        path.disabled = version.disabled = importPackage.disabled = taskRunning;
        importer.append(pathLabel, versionLabel, importError, importPackage);
        card.append(importer);
        if (importFeedback.has(target.id)) {
          const feedback = element("p", importFeedback.get(target.id), "update-import-result");
          feedback.setAttribute("role", "status");
          card.append(feedback);
        }
      }
      card.prepend(heading, status, versions, metadata);
      if (target.note) card.append(element("p", target.note, "studio-note"));
      if (target.error) card.append(element("p", target.error, "studio-error"));
      card.append(actions);
      if (pendingTargets.has(target.id)) {
        card.setAttribute("aria-busy", "true");
        for (const node of card.querySelectorAll("button, select, input")) node.disabled = true;
      }
      cards.append(card);
    }
    const task = next.installTask;
    taskText.textContent = task ? (task.status === "running" ? "版本安装执行中；暂停自动检查不会中断已确认的手动安装。" : task.status === "succeeded" ? "版本安装完成。" : "版本安装失败：" + task.error) : "";
    if (task?.status === "running" && !pollPending && updates.open) {
      pollPending = true;
      later(async () => { pollPending = false; if (updates.open) await refresh(); }, 1500);
    }
  };
  const refresh = async () => {
    try { render(await request("update-status")); }
    catch (error) { showError(updateError, error); }
  };
  const savePolicy = async (paused) => {
    if (policyBusy || !state) return;
    policyBusy = true;
    pause.disabled = true;
    try { render(await request("update-policy", { paused, intervalMinutes: Number(interval.value) })); }
    catch (error) { showError(updateError, error); }
    finally { policyBusy = false; pause.disabled = !state; }
  };
  const pause = button("读取暂停状态", () => savePolicy(state?.policy.paused === false));
  pause.dataset.heigeRole = "update-pause";
  pause.disabled = true;
  listen(interval, "change", () => savePolicy(state?.policy.paused !== false));
  const policyActions = element("div", undefined, "studio-actions");
  policyActions.append(pause, interval);
  updates.append(policyText, policyActions, scope, updateError, cards, taskText);
  listen(updates, "toggle", () => { if (updates.open) void refresh(); });

  const library = disclosure("Dream-Skin 社区主题库", "community-library");
  library.append(element("p", "先看在线图片，再决定安装。预览不下载主题包；安装时校验完整包并安全转换，不执行社区 CSS。", "studio-note"));
  const search = element("input", undefined, "community-search");
  search.type = "search";
  search.placeholder = "搜索社区主题";
  search.maxLength = 64;
  search.setAttribute("aria-label", "搜索社区主题");
  const sort = element("select", undefined, "community-sort");
  sort.setAttribute("aria-label", "社区主题排序");
  for (const [value, label] of [["popular", "热门"], ["recent", "最新"], ["favorites", "收藏最多"]]) {
    const option = element("option", label); option.value = value; sort.append(option);
  }
  const libraryState = element("p", "展开后加载主题列表。", "community-state");
  libraryState.setAttribute("aria-live", "polite");
  const grid = element("div", undefined, "community-grid");
  const preview = element("section", undefined, "community-preview");
  preview.hidden = true;
  let offset = 0;
  let loaded = false;
  let loading = false;
  let total = 0;
  let packageBusy = false;
  const packageAction = async (item, action, apply) => {
    if (packageBusy) return;
    packageBusy = true;
    grid.setAttribute("aria-busy", "true");
    libraryState.textContent = action === "community-preview" ? "正在加载在线图片，未下载主题包…" : "正在校验并安装主题…";
    try {
      const theme = await request(action, { id: item.id });
      assertCurrent();
      if (action === "community-preview") {
        if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(theme.dataUrl || "")) throw new Error("预览格式无效");
        const image = element("img");
        image.src = theme.dataUrl;
        image.alt = theme.name;
        preview.replaceChildren(element("strong", theme.name), image, element("p", theme.compatibility, "studio-note"), button("关闭预览", () => { preview.hidden = true; }));
        preview.hidden = false;
        libraryState.textContent = "预览已校验；尚未修改当前主题。";
      } else {
        await installTheme(theme, apply);
        libraryState.textContent = (apply ? "已安装，应用结果请查看面板顶部提示。" : "已安装到「我的主题」。") + (theme.adjusted ? " 已自动提高文字对比度。" : "") + " " + theme.compatibility;
      }
    } catch (error) { showError(libraryState, error); }
    finally { packageBusy = false; grid.setAttribute("aria-busy", "false"); }
  };
  const load = async () => {
    if (loading) return;
    loading = true;
    previous.disabled = next.disabled = searchButton.disabled = sort.disabled = true;
    libraryState.textContent = "正在连接主题库…";
    try {
      const result = await request("community-list", { q: search.value, sort: sort.value, offset });
      assertCurrent();
      if (!Array.isArray(result.items)) throw new Error("主题列表无效");
      loaded = true;
      total = result.total;
      grid.replaceChildren();
      preview.hidden = true;
      for (const item of result.items) {
        const card = element("article", undefined, "community-card");
        const palette = element("div", undefined, "community-palette");
        for (const color of Object.values(item.colors || {})) {
          if (!/^#[a-f0-9]{6}$/i.test(color)) continue;
          const swatch = element("span"); swatch.style.backgroundColor = color; palette.append(swatch);
        }
        const actions = element("div", undefined, "studio-actions");
        actions.append(button("预览", () => packageAction(item, "community-preview", false)), button("安装", () => packageAction(item, "community-install", false)), button("安装并应用", () => packageAction(item, "community-install", true)));
        for (const child of actions.children) child.disabled = !item.sha256;
        card.append(palette, element("strong", item.name), element("p", (item.author || "作者未提供") + " · " + item.downloads + " 次下载", "studio-note"), element("p", "许可：" + (item.license || "未声明，请联系作者确认") + " · " + (item.bytes / 1048576).toFixed(2) + " MiB", "studio-note"), actions);
        if (!item.sha256) card.append(element("p", "缺少 SHA-256，已禁用安装", "studio-note"));
        grid.append(card);
      }
      libraryState.textContent = result.items.length ? "共 " + total + " 个 · 第 " + (Math.floor(offset / 12) + 1) + " 页" : "没有匹配的主题。";
    } catch (error) { showError(libraryState, error); }
    finally {
      loading = false;
      searchButton.disabled = sort.disabled = false;
      previous.disabled = offset === 0;
      next.disabled = offset + 12 >= total;
    }
  };
  const searchButton = button("搜索 / 刷新", () => { offset = 0; void load(); });
  const previous = button("上一页", () => { offset = Math.max(0, offset - 12); void load(); });
  const next = button("下一页", () => { offset += 12; void load(); });
  previous.disabled = next.disabled = true;
  listen(sort, "change", () => { offset = 0; void load(); });
  listen(search, "keydown", (event) => { if (event.key === "Enter") { offset = 0; void load(); } });
  const searchBar = element("div", undefined, "studio-actions");
  searchBar.append(search, sort, searchButton);
  const pager = element("div", undefined, "studio-actions"); pager.append(previous, next);
  library.append(searchBar, libraryState, preview, grid, pager);
  listen(library, "toggle", () => { if (library.open && !loaded) void load(); });
  if (!control?.available) {
    policyText.textContent = libraryState.textContent = "此宿主没有安全控制通道；请从 Codex 内的 Xiaox Codex Skin Studio 管理。WorkBuddy 的本地主题功能仍可使用。";
    interval.disabled = searchButton.disabled = sort.disabled = search.disabled = true;
  }
}
