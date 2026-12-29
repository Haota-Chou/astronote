"use strict";

const { currentPage, foregroundWebView, mainLeaf, samePage } = require("../../infrastructure/web-viewer.js");

// Obsidian can activate the sidebar between pointerdown and click. Replacing
// the button then discards the click. Only the native click runs its action.
const presses = new WeakMap();

function finishContextPress(view) {
  presses.get(view)?.finish();
}

function retainContextPress(view) {
  const press = presses.get(view);
  if (!press) return false;
  if (press.current()) return true;
  press.invalidate();
  return false;
}

function beginContextPress(view, button, event) {
  if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
  finishContextPress(view);
  const page = currentPage(view);
  if (!button.isConnected || (!page && foregroundWebView(view))) return;

  const doc = button.ownerDocument;
  const win = doc.defaultView;
  const controller = new win.AbortController();
  const options = { capture: true, signal: controller.signal };
  const pointer = event.pointerId;
  const choice = view._webChoice;
  const context = () => {
    const s = view.plugin.settings, vendor = s.activeVendor, config = s.vendors[vendor];
    const owner = view.getCurrentConversation();
    const leaf = mainLeaf(view), file = leaf?.view?.file;
    return [leaf, leaf?.view, file, file?.path, owner, view._webChoice, view._webRead, view._browseLink, view._browseLink?.revision,
      view._webAccessEpoch, view._webPaused?.has(owner), view.plugin._changingWebAccess,
      view.inputEl.value, s.language, s.autoBrowseWeb, s.enhancedActions, s.windowActions,
      s.permissionMode, s.activeWorkspace, s.includeActiveNote, vendor, config?.baseUrl, config?.mode, config?.cliPath,
      ...view.pendingAttachments];
  };
  const before = context();
  function current() {
    if (view._closed || !button.isConnected || !view.contextRowEl?.contains(button)) return false;
    if (page ? !samePage(page, currentPage(view)) : foregroundWebView(view)) return false;
    const now = context();
    return now.length === before.length && now.every((v,i) => v === before[i]);
  }
  function finish() {
    presses.delete(view);
    controller.abort();
  }
  function invalidate() {
    finish();
    if (view._webChoice === choice) view._webChoice = null;
  }
  function cancel() {
    invalidate();
    if (button.isConnected && !view._closed) view.renderContextRow();
  }
  presses.set(view,{current,finish,invalidate});
  doc.addEventListener("pointerup", e => {
    if (e.pointerId !== pointer) return;
    if (current()) finish();
    else cancel();
  }, options);
  doc.addEventListener("pointercancel", e => {
    if (e.pointerId === pointer) cancel();
  }, options);
  win.addEventListener("blur", e => { if (e.target === win) cancel(); }, options);
  // A same-address reload also invalidates a press. The guest and its URL
  // are held only for the gesture and are not written to settings or logs.
  if (!page) return;
  for (const type of ["did-start-navigation","did-navigate-in-page","destroyed","render-process-gone"]) {
    page.guest.addEventListener(type,e => { if (e.isMainFrame !== false) cancel(); },options);
  }
}

module.exports = { beginContextPress, finishContextPress, retainContextPress };
