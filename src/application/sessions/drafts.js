"use strict";

const { dirtyDraft, flushDraft, mountDraft } = require("./recovery.js");
const { Notice } = require("obsidian");
const { resetWebAccess } = require("../web-link.js");
const { tr } = require("../../i18n/index.js");

// Views hold drafts by conversation object, not its title or a reusable ID.
// This state is intentionally absent from settings, sessions and history.
function slot(view, conv) {
  const slots = view._composerDrafts ||= new WeakMap();
  if (!slots.has(conv)) slots.set(conv, { loading: 0, snapshot: null });
  return slots.get(conv);
}

function hasComposerDraft(view, conv) {
  if (!conv) return false;
  const draft = view._composerDrafts?.get(conv);
  if (draft?.loading) return true;
  if (view._composerOwner === conv) return Boolean(view.inputEl?.value || view.pendingAttachments.length);
  const saved = draft?.snapshot;
  return Boolean(saved?.text || saved?.attachments.length);
}

function switchComposer(view) {
  const input = view.inputEl;
  if (!input || view._closed) return;
  const next = view.getCurrentConversation();
  const previous = view._composerOwner;
  if (!next) return;
  if (next===previous) {mountDraft(view,next);return;}
  resetWebAccess(view);
  view._webRead?.abort();
  view._webRead = null;
  if (!previous) {
    view._composerOwner = next;
    mountDraft(view,next);
    return;
  }
  flushDraft(view,previous);
  if (view._notePicker) view.closePopover({ immediate: true });
  if (hasComposerDraft(view, previous) || view._inputHistoryDraft) {
    slot(view, previous).snapshot = {
      text: input.value, start: input.selectionStart, end: input.selectionEnd,
      direction: input.selectionDirection, scroll: input.scrollTop,
      attachments: view.pendingAttachments, starter: view._starterDraft,
      history: view._inputHistoryDraft, historyIndex: view._inputHistoryIndex,
      browsing: view._inputHistoryBrowsing
    };
  } else view._composerDrafts?.delete(previous);
  view._composerOwner = next;

  const draft = view._composerDrafts?.get(next);
  const saved = draft?.snapshot;
  if (draft) draft.snapshot = null;
  // Do not let a textarea's undo stack pull another chat back into the input.
  input.value = "";
  view.pendingAttachments = saved?.attachments || [];
  view._starterDraft = saved?.starter || null;
  view.resetInputHistoryNav();
  if (saved) {
    input.value = saved.text;
    input.setSelectionRange?.(saved.start, saved.end, saved.direction);
    if (saved.historyIndex >= 0) {
      view._inputHistoryDraft = saved.history;
      view._inputHistoryIndex = saved.historyIndex;
      view._inputHistoryBrowsing = saved.browsing;
      view._inputHistoryConvId = next.id;
    }
  }
  mountDraft(view,next);
  view.renderContextRow();
  view.autoResizeTextarea();
  input.scrollTop = saved?.scroll || 0;
}

function composerReady(view) {
  if (view._closed) return false;
  if (view._composerOwner && view._composerOwner !== view.getCurrentConversation()) {
    switchComposer(view);
    return false;
  }
  if (view._composerDrafts?.get(view._composerOwner)?.loading) {
    new Notice(tr("Wait for the attachments to load, then send again.", "附件还在读取，请稍后再发送。"));
    return false;
  }
  return true;
}

function startFileBatch(view) {
  switchComposer(view);
  const owner = view._composerOwner;
  if (!owner || view._closed) return null;
  const draft = slot(view, owner);
  draft.loading++;
  const alive = () => !view._closed && view._composerDrafts?.get(owner) === draft;
  return {
    alive,
    add(attachment) {
      if (!attachment || !alive()) return;
      const list = view._composerOwner === owner ? view.pendingAttachments : draft.snapshot?.attachments;
      list?.push(attachment);
    },
    finish() {
      draft.loading--;
      if(alive())dirtyDraft(view,owner);
      return alive() && view._composerOwner === owner;
    }
  };
}

module.exports = { composerReady, hasComposerDraft, startFileBatch, switchComposer };
