"use strict";

const { parseFrontMatterAliases } = require("obsidian");
const { allowedNote, noteCandidate } = require("../core/note-mentions.js");

// This index belongs to one open picker. Never read bodies while searching,
// persist a file list, or use the model workspace in place of the vault.
async function indexNotes(view, canceled, showRecent) {
  const { vault, workspace, metadataCache } = view.app;
  const settings = view.plugin.settings;
  const active = workspace.getActiveFile()?.path;
  const recent = new Map();
  for (const name of [active, ...(workspace.getLastOpenFiles?.() || [])]) {
    if (name && !recent.has(name)) recent.set(name, recent.size);
  }
  const excluded = new Set(view.pendingAttachments.filter(a => a.vaultNote).map(a => a.sourcePath));
  if (settings.includeActiveNote && settings.permissionMode !== "chat-only") excluded.add(active);

  const notes = [];
  const files = vault.getMarkdownFiles();
  const add = file => {
    if (!allowedNote(file, vault.configDir) || excluded.has(file.path)) return;
    let aliases;
    try {
      const frontmatter = metadataCache?.getFileCache(file)?.frontmatter;
      if (frontmatter) aliases = parseFrontMatterAliases(frontmatter);
    } catch (_) { /* A bad alias must not hide a valid note. */ }
    notes.push(noteCandidate(file, aliases, recent.get(file.path)));
  };
  // The default page is complete once all recent files and the first 32
  // regular entries are known. Do not reshuffle it under the pointer.
  const pause = () => new Promise(resolve => window.setTimeout(resolve, 0));
  const first = new Set();
  let offset = 0;
  if (showRecent && files.length > 256) {
    for (const path of recent.keys()) {
      const file = vault.getAbstractFileByPath(path);
      if (file) {
        first.add(file);
        add(file);
      }
      if (notes.length >= 32) break;
    }
    while (offset < files.length && notes.length < 32) {
      const file = files[offset++];
      if (!first.has(file)) add(file);
    }
    showRecent(notes.slice());
    await pause();
    if (canceled()) return [];
  }
  let start = Date.now();
  for (let i = offset; i < files.length; ++i) {
    if (i % 64 === 0 && Date.now() - start >= 6) {
      await pause();
      if (canceled()) return [];
      start = Date.now();
    }
    if (!first.has(files[i])) add(files[i]);
  }
  return notes;
}

function notePickerContext(view) {
  const input = view.inputEl;
  const conv = view.getCurrentConversation();
  const { activeVendor, activeWorkspace, permissionMode } = view.plugin.settings;
  const vault = view.app.vault;
  return () => {
    const settings = view.plugin.settings;
    return !view._closed && view.inputEl === input && view.app.vault === vault &&
      settings.activeVendor === activeVendor && settings.activeWorkspace === activeWorkspace &&
      settings.permissionMode === permissionMode && view.getCurrentConversation() === conv;
  };
}

function isNoteAttached(view, path) {
  const { permissionMode, includeActiveNote } = view.plugin.settings;
  return (permissionMode !== "chat-only" && includeActiveNote && view.app.workspace.getActiveFile()?.path === path) ||
    view.pendingAttachments.some(a => a.vaultNote && a.sourcePath === path);
}

function selectable(view, { file, path }) {
  const { vault } = view.app;
  return file.path === path && allowedNote(file, vault.configDir) &&
    vault.getAbstractFileByPath(path) === file && !isNoteAttached(view, path);
}

// Only a deliberate choice starts a read. Revalidate both the file identity
// and the original draft before the result can enter the composer.
async function readNoteQuote(view, note, current) {
  const input = view.inputEl;
  const draft = input.value;
  const valid = () => current() && view.inputEl === input && input.value === draft && selectable(view, note);
  if (!valid()) return null;
  const text = await view.app.vault.cachedRead(note.file);
  if (!valid() || !text.trim()) return null;
  return { text, sourcePath: note.path, source: { path: note.path }, vaultNote: true };
}

module.exports = { indexNotes, isNoteAttached, notePickerContext, readNoteQuote };
