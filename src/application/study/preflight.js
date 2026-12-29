"use strict";

const { omissions } = require("../turn-options.js");
const { allowedFile } = require("./focus.js");
const { autoEnabled, connectedTab, windowEnabled } = require("../web-link.js");
const { workspaceKey } = require("../../core/study/state.js");
const { currentPage, mainLeaf, samePage, readCurrentPage } = require("../../infrastructure/web-viewer.js");
const { ownerWindow, viewEntries } = require("../../infrastructure/window-view.js");
const { windowPixels } = require("../../infrastructure/window-pixels.js");
const { captureViewer } = require("../../infrastructure/viewer-image.js");
const { readNoteReference } = require("../../infrastructure/note-reference.js");
const { featureStatus } = require("../../infrastructure/cli/diagnostics.js");
const { publicLocation } = require("../../core/viewer.js");

// A self-test is an explicit, local request in the foreground only. It never
// acquires another grant, starts a turn, chooses a different target, or sends
// content to the model. Drop all content, including protected pixels.
async function selfCheck({view,s,current,signal}) {
  const tests={};
  const settings=view.plugin.settings,leaf=mainLeaf(view),file=leaf?.view?.file;
  const page=currentPage(view);
  const cfg=settings.vendors[s.vendor] || {};
  const epoch=view._webAccessEpoch;
  const valid=()=>!signal.aborted && current() && !view.isConvBusy(s.conv.id) && epoch===view._webAccessEpoch &&
    view.plugin.settings===settings && s.chat.project===s.id && mainLeaf(view)===leaf && !view.plugin._changingWebAccess;
  const vault=()=>valid() && settings.permissionMode!=="chat-only" && workspaceKey(view.getVaultBasePath())===s.wsId;
  if(!valid())return {vault:"busy"};
  if(s.vendor==="codex")tests.features=await featureStatus(cfg.cliPath,signal);
  tests.vault=!vault()?"disabled":view.app.vault.getRoot?.()?.children ? "ok":"unavailable";
  const omitted=key=>omissions(s.conv).has("*") || omissions(s.conv).has(key);
  const note=()=>vault() && !!file && leaf?.view?.file===file && allowedFile(view,s,file.path) && !omitted(file.path);
  const pixels=()=>note() && windowEnabled(view);
  if(!valid())return {vault:"changed_tab"};
  if(!page) {
    tests.browser="no_viewer";
    if(!file || file.extension!=="md")tests.file="missing";
    else if(!note())tests.file="disabled";
    else {
      const data=await readNoteReference(view,file,note);
      tests.file=typeof data==="string" && note()?"ok":"protected";
    }
    if(!pixels())tests.capture="disabled";
    else if(tests.file!=="ok")tests.capture="protected";
    else {
      const host=ownerWindow(view);
      const active=viewEntries(view,true).find(e=>e.leaf===leaf && e.item.active && e.item.visible);
      const result=host && active && await windowPixels(host,active,{scope:"view"},signal,pixels);
      tests.capture=result?.image && pixels()?"ok":result?.code || "unavailable";
    }
    return tests;
  }
  const granted=()=>valid() && !omitted("web") && (autoEnabled(view) || connectedTab(view)) && samePage(page,currentPage(view));
  if(!granted())return {...tests,browser:"disabled"};
  if(!publicLocation(page.url))return {...tests,browser:"protected"};
  const r=await readCurrentPage(view,page,signal,true);
  tests.browser=r.error || (granted() && r.text?"ok":"changed_tab");
  if(tests.browser==="ok" && granted() && settings.enhancedActions && autoEnabled(view)) {
    const result=await captureViewer(view,page,signal,{},null);
    tests.capture=result?.image && granted() && settings.enhancedActions && autoEnabled(view)?"ok":result?.code || "unavailable";
  } else tests.capture=tests.browser==="ok"?"disabled":tests.browser;
  return tests;
}

module.exports = { selfCheck };
