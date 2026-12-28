"use strict";

const pending = new WeakMap();

// Reading view interpolates source lines over the rendered table. Markdown's
// separator row takes no space, so a line that the host scrolls to the top
// can end up just above the viewport. Leave the editor and other links alone.
async function openReplyDocument(view, leaf, file, eState) {
  const ticket = {};
  const path = file.path, modified = file.stat?.mtime;
  pending.set(leaf, ticket);
  await leaf.openFile(file, { active: true, eState });
  const line = eState?.line;
  const target = leaf.view, preview = target?.previewMode;
  if (!Number.isSafeInteger(line) || line < 2 || target?.getMode?.() !== "preview" ||
      !preview?.getScroll || !preview.applyScroll || !preview.containerEl) return;
  const sections = view.app.metadataCache?.getFileCache?.(file)?.sections;
  const table = sections?.find(s => s.type === "table" &&
    line >= s.position.start.line + 2 && line <= s.position.end.line);
  if (!table) return;

  const root = preview.containerEl;
  const win = root.ownerDocument.defaultView;
  const start = table.position.start.line;
  const count = table.position.end.line - start - 1;
  const started = Date.now();
  let frames = 0;
  const check = () => {
    if (Date.now() - started > 500 || view._closed || pending.get(leaf) !== ticket || leaf.view !== target ||
        target.file !== file || file.path !== path || file.stat?.mtime !== modified ||
        target.getMode() !== "preview" || !root.isConnected ||
        view.app.workspace.activeLeaf !== leaf) return;
    const scroll = preview.getScroll();
    if (!Number.isFinite(scroll) || Math.abs(scroll - line) > 0.25) {
      if (++frames < 8) win.requestAnimationFrame(check);
      return;
    }
    // Use the native reading-mode coordinate. A theme may render its own
    // table widget. Mark a row only when its identity is unambiguous.
    preview.applyScroll(Math.max(start, line - 2));
    const bounds = root.getBoundingClientRect();
    const tables = Array.from(root.querySelectorAll("table > tbody")).filter(body => {
      if (body.rows.length !== count || body.closest(".markdown-embed, .internal-embed")) return false;
      const rect = body.getBoundingClientRect();
      return rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    if (tables.length !== 1) return;
    const row = tables[0].rows[line - start - 2];
    const rect = row.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }
    // No data attributes, new focus targets, or lasting changes to the note.
    const mark = { outline: "2px solid var(--interactive-accent)", outlineOffset: "-2px" };
    row.animate?.([mark, mark], 2200);
  };
  win.requestAnimationFrame(check);
}

module.exports = { openReplyDocument };
