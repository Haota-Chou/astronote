"use strict";

const { previewNote } = require("../chat/preview.js");
const { allowedNote } = require("../../core/note-mentions.js");
const { locateExcerpt, sourceLabel, uniqueSources, validBox, validSource } = require("../../core/sources.js");
const { tr } = require("../../i18n/index.js");
const { resolvePathInsideRoot } = require("../../infrastructure/paths.js");
const { verifyDiskTarget } = require("../../infrastructure/storage/workspace.js");
const fs = require("fs");
const { Modal, Notice } = require("obsidian");
const { protectedFolder } = require("../../core/paths.js");
const { astralButton, styleModal } = require("../shared/controls.js");

// Crop the PDF's own rendered pixels. The viewer may be scaled or on a HiDPI screen.
function cropPdfPage(node, rect) {
  const canvas = node?.closest?.(".page[data-page-number]")?.querySelector("canvas");
  if (!canvas?.width || !canvas?.height) return "";
  const b = canvas.getBoundingClientRect();
  if (!b.width || !b.height || rect.left < b.left || rect.right > b.right || rect.top < b.top || rect.bottom > b.bottom) return "";
  const sx = canvas.width / b.width, sy = canvas.height / b.height;
  const w = rect.width * sx, h = rect.height * sy;
  const scale = Math.min(1, 2400 / Math.max(w, h));
  const out = canvas.ownerDocument.createElement("canvas");
  out.width = Math.max(1, Math.round(w * scale));
  out.height = Math.max(1, Math.round(h * scale));
  try {
    out.getContext("2d").drawImage(canvas, (rect.left - b.left) * sx, (rect.top - b.top) * sy, w, h, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  } catch (_) { return ""; }
}

async function revealSource(view, s) {
  if (!validSource(s)) return;
  const { workspace, vault } = view.app;
  const missing = tr("Source unavailable", "来源不可用");
  if (s.external) {
    const root = view.getActiveWorkspacePath();
    if (root !== s.external || !["read-only", "workspace-ask", "workspace-write", "full-access"].includes(view.plugin.settings.permissionMode)) throw new Error(missing);
    const check = resolvePathInsideRoot(root, s.path, vault.configDir);
    if (!check.ok) throw new Error(missing);
    await verifyDiskTarget(root, check);
    const text = await fs.promises.readFile(check.absPath, "utf8");
    const pos = locateExcerpt(text, s);
    const modal = new Modal(view.app);
    modal.contentEl.createEl("h3", { text: sourceLabel(s) });
    const block = modal.contentEl.createEl("pre", { cls: "mais-modal-preview", attr: { tabindex: "0" } });
    const offset = pos ? text.split("\n", pos.line).reduce((sum, t) => sum + t.length + 1, 0) + pos.ch : 0;
    block.append(text.slice(Math.max(0, offset - 400), offset));
    block.createEl("mark", { text: text.slice(offset, offset + (pos?.length || 0)) });
    block.append(text.slice(offset + (pos?.length || 0), offset + 12000));
    modal.open();
    return;
  }
  if (s.path.split(/[\\/]/).some(part => protectedFolder(part, vault.configDir))) throw new Error(missing);
  const file = vault.getAbstractFileByPath(s.path);
  if (!file || file.children) throw new Error(missing);
  const pdfPage = /\.pdf$/i.test(s.path) && Number.isSafeInteger(s.page) && s.page > 0 ? s.page : 0;
  if (pdfPage) {
    await workspace.openLinkText(file.path + "#page=" + pdfPage, "", "tab");
    if (!validBox(s.box)) return;
    const recent = workspace.getMostRecentLeaf?.(workspace.rootSplit);
    const pdf = recent?.view?.file === file ? recent : workspace.getLeavesOfType("pdf").filter(l => l.view.file === file).at(-1);
    for (let attempt = 0; attempt < 30 && pdf?.view?.file === file; attempt++) {
      const el = pdf.view.containerEl.querySelector('.page[data-page-number="' + pdfPage + '"]');
      if (el && el.clientHeight && el.querySelector("canvas")) {
        const [x, y, x2, y2] = s.box;
        const marker = el.createDiv({ cls: "mais-pdf-marker" });
        marker.setCssProps({ left: x / 100 + "%", top: y / 100 + "%", width: (x2 - x) / 100 + "%", height: (y2 - y) / 100 + "%" });
        marker.scrollIntoView({ block: "center", inline: "nearest" });
        window.setTimeout(() => marker.remove(), 4200);
        return;
      }
      await new Promise(resolve => window.setTimeout(resolve, 100));
    }
    return;
  }
  const activeAtClick = workspace.activeLeaf;
  const needsSelection = Boolean(s.excerpt || s.line);
  const leaf = workspace.getLeavesOfType("markdown").find(l => l.view.file === file &&
    (!needsSelection || l.view.getMode?.() !== "preview")) || workspace.getLeaf("tab");
  if (leaf.view.file !== file) await leaf.openFile(file, needsSelection ? { state: { mode: "source" } } : {});
  await workspace.revealLeaf(leaf);
  // Revealing an already loaded tab can leave getActiveFile() pointing at
  // the previous document while focus remains in the sidebar.
  if (leaf.view.file !== file || (workspace.activeLeaf !== activeAtClick && workspace.activeLeaf !== leaf)) return;
  workspace.setActiveLeaf?.(leaf, { focus: true });
  const editor = leaf.view.editor;
  if (!needsSelection || !editor || leaf.view.file !== file) return;
  const pos = locateExcerpt(editor.getValue(), s);
  if (!pos) return new Notice(tr("Source text changed or is ambiguous. Opened the file.", "原文已变化或存在多处匹配，已打开文件。"));
  const from = { line: pos.line, ch: pos.ch };
  const to = editor.offsetToPos(editor.posToOffset(from) + pos.length);
  editor.setSelection(from, to);
  editor.scrollIntoView({ from, to }, true);
}

function renderAttachmentImage(app, parent, att) {
  const label = att.source?.page ? sourceLabel(att.source) : att.name || tr("Image", "图片");
  if (!/^data:image\/[\w+.-]+;base64,/i.test(att.dataUrl)) {
    parent.createSpan({ text: label });
    return;
  }
  if (att.source?.page) parent.addClass("mais-region-thumb");
  const button = parent.createEl("button", { cls: "mais-image-open", attr: {
    type: "button", title: label, "aria-label": label
  } });
  const attr = { src: att.dataUrl, alt: label };
  button.createEl("img", { attr });
  if (att.source?.page) button.createSpan({ text: label });
  button.addEventListener("click", () => {
    const modal = new Modal(app);
    styleModal(modal, "mais-review");
    modal.contentEl.addClass("mais-image-preview");
    modal.contentEl.createEl("h3", { text: label });
    modal.contentEl.createEl("img", { attr });
    modal.open();
  });
}

function sourceButton(view, parent, s, label, icon, cls) {
  const button = astralButton(parent, label, icon, () => revealSource(view, s), cls);
  button.title = [s.path, s.excerpt || ""].filter(Boolean).join("\n");
  if (!s.external && /\.md$/i.test(s.path) && !s.path.includes("#")) {
    button.addEventListener("mouseover", event => {
      if (button.contains(event.relatedTarget)) return;
      const { vault } = view.app;
      const file = vault.getAbstractFileByPath(s.path);
      if (!allowedNote(file, vault.configDir) || file.path !== s.path) return;
      previewNote(view, event, button, file, "", s.path);
    });
  }
  return button;
}

function renderSources(view, parent, sources) {
  const unique = uniqueSources(sources || []);
  if (!unique.length) return;
  const area = parent.createEl("details", { cls: "mais-sources" });
  area.open = unique.length <= 3;
  area.createEl("summary", { text: tr("Sources for this turn · {0}", "本轮材料 · {0}", unique.length) });
  const links = area.createDiv({ cls: "mais-source-links" });
  for (const s of unique) {
    sourceButton(view, links, s, sourceLabel(s, unique),
      s.page ? "book-open" : s.search ? "search" : "file-text", "mais-source-link");
  }
}

module.exports = { cropPdfPage, renderAttachmentImage, renderSources, revealSource, sourceButton };
