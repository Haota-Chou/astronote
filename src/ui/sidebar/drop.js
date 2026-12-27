"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { allowedNote } = require("../../core/note-mentions.js");
const { matchesNoteDrop } = require("../../core/note-drop.js");
const { isNoteAttached, notePickerContext, readNoteQuote } = require("../../application/note-quotes.js");
const { startFileBatch } = require("../../application/sessions/drafts.js");
const { quoteAttachment } = require("./attachments.js");

async function attachDroppedNote(view, drag) {
  const { path, current } = drag;
  if (isNoteAttached(view, path)) {
    new Notice(tr("This note is already attached.", "这篇笔记已在引用中。"));
    return;
  }
  const batch = startFileBatch(view);
  if (!batch) return;
  view.inputEl.focus({ preventScroll: true });
  try {
    const quote = await readNoteQuote(view, drag, current);
    if (!current() || !batch.alive()) return;
    if (quote) batch.add(quoteAttachment(quote));
    else if (!isNoteAttached(view, path)) new Notice(tr("Source unavailable", "来源不可用"));
  } catch (_) {
    if (current()) new Notice(tr("Source unavailable", "来源不可用"));
  } finally {
    if (batch.finish()) view.renderContextRow();
  }
}

function bindComposerDrop(view) {
  const card = view.composerCardEl;
  const doc = card.ownerDocument;
  const overlay = view.dropOverlayEl;
  const filesLabel = overlay.textContent;
  let drag;
  const hide = () => {
    card.removeClass("is-dragover");
    if (overlay.hasClass("is-vault-note")) {
      overlay.removeClass("is-vault-note");
      overlay.textContent = filesLabel;
    }
  };
  const end = () => {
    drag = null;
    hide();
  };
  view.registerDomEvent(doc, "dragstart", ev => {
    end();
    if (!ev.isTrusted || view._closed) return;
    const row = ev.target.closest?.(".nav-file-title[data-path]");
    if (!row || !view.app.workspace.getLeavesOfType("file-explorer").some(leaf => leaf.view?.containerEl?.contains(row))) return;
    const path = row.dataset.path;
    const { vault } = view.app;
    const file = vault.getAbstractFileByPath(path);
    if (!allowedNote(file, vault.configDir)) return;
    drag = { file, path, current: notePickerContext(view) };
  }, true);
  view.registerDomEvent(doc, "dragend", end, true);

  // Both host versions expose a URI. The optional Obsidian drag ID is absent
  // on older hosts, so check the same-document start and exact URI instead.
  const noteDrag = ev => drag && ev.isTrusted && ev.dataTransfer?.types.includes("text/uri-list");
  card.addEventListener("dragover", ev => {
    const data = ev.dataTransfer;
    if (noteDrag(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      data.dropEffect = "copy";
      const mode = ev.altKey ? "link" : "quote";
      if (!overlay.hasClass("is-vault-note") || overlay.dataset.mode !== mode) {
        overlay.dataset.mode = mode;
        overlay.empty();
        overlay.addClass("is-vault-note");
        overlay.createSpan({ text: drag.file.name });
        overlay.createSpan({ text: ev.altKey
          ? tr("Drop to insert link", "松开插入链接")
          : tr("Drop to quote · Alt for link", "松开引用 · Alt 保留链接") });
      }
    } else if (data && (data.types.includes("Files") || data.files.length)) {
      ev.preventDefault();
    } else {
      if (drag) hide();
      return;
    }
    card.addClass("is-dragover");
  });
  card.addEventListener("dragleave", ev => {
    if (!card.contains(ev.relatedTarget)) hide();
  });
  card.addEventListener("drop", async ev => {
    const data = ev.dataTransfer;
    const note = noteDrag(ev) && drag;
    end();
    if (note) {
      const uri = data.getData("text/uri-list");
      if (!matchesNoteDrop(uri, view.app.vault.getName(), note.path)) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (!note.current()) return;
      // Native Alt+drop can replace this sidebar with a file leaf.
      if (ev.altKey) {
        const input = view.inputEl;
        input.setRangeText(uri, input.selectionStart, input.selectionEnd, "end");
        view.resetInputHistoryNav();
        view.autoResizeTextarea();
        input.focus({ preventScroll: true });
      } else await attachDroppedNote(view, note);
    } else if (data?.files.length) {
      ev.preventDefault();
      await view.addAttachmentFiles(data.files);
    }
  });
}

module.exports = { bindComposerDrop };
