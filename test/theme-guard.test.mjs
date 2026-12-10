import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { createThemeGuard } from "../src/theme-guard.mjs";
import { safeThemeColors } from "../src/theme-safety.mjs";
import { menuWindow } from "./helpers/menu-window.mjs";

test("guard disables theme styling that makes a previously visible input region disappear", async (t) => {
  const window = new Window(); t.after(() => window.happyDOM.abort());
  const document = window.document;
  document.body.innerHTML = '<div class="composer-surface-chrome"><input value="keep"></div>';
  const node = document.querySelector("div"); node.getBoundingClientRect = () => ({ width: 200, height: 40 });
  const style = document.createElement("style"); document.head.append(style);
  const callbacks = []; const notes = [];
  const guard = createThemeGuard({ document, style, later: (fn) => callbacks.push(fn), note: (text) => notes.push(text), safeColors: safeThemeColors });
  const before = guard.before(); assert.equal(before.length, 1);
  style.textContent = ".composer-surface-chrome{display:none}";
  guard.after(before); callbacks[0]();
  assert.match(style.textContent, /disabled/);
  assert.equal(guard.isDisabled(), true);
  assert.equal(document.querySelector("input").value, "keep");
  assert.equal(notes.length, 1);
});

test("theme guard corrects low contrast without changing the host DOM", async (t) => {
  const window = new Window(); t.after(() => window.happyDOM.abort());
  const { document } = window; const style = document.createElement("style"); document.head.append(style);
  style.textContent = ":root{--heige-text:#eeeeee;--heige-surface:#ffffff}";
  const callbacks = []; const notes = [];
  const guard = createThemeGuard({ document, style, later: (fn) => callbacks.push(fn), note: (text) => notes.push(text), safeColors: safeThemeColors });
  guard.after([]); callbacks[0]();
  assert.match(style.textContent, /--heige-text: #111111 !important/); assert.equal(notes.length, 1);
});

test("reduced motion disables entrance and skipping preserves panel focus", async (t) => {
  const reduced = await menuWindow(); t.after(() => reduced.window.happyDOM.abort());
  reduced.window.matchMedia = () => ({ matches: true }); reduced.trigger.click();
  assert.equal(reduced.panel.querySelector('[data-heige-role="skip-intro"]'), null);
  const normal = await menuWindow(); t.after(() => normal.window.happyDOM.abort()); normal.trigger.click();
  const skip = normal.panel.querySelector('[data-heige-role="skip-intro"]'); skip.focus(); skip.click();
  assert.equal(normal.document.activeElement, normal.closeButton);
});
