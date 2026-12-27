"use strict";


function sourceFromView(view, text = "") {
  if (!view?.file) return null;
  const source = { path: view.file.path };
  if (text) {
    source.excerpt = text.trim().slice(0, 240);
    const selection = view.editor?.getSelection?.();
    if (selection && selection.trim() === text.trim()) {
      const from = view.editor.getCursor("from");
      const prefix = selection.slice(0, selection.length - selection.trimStart().length).split("\n");
      source.line = from.line + prefix.length;
      source.ch = (prefix.length === 1 ? from.ch : 0) + prefix.at(-1).length;
    }
  }
  return source;
}

function viewUnderNode(app, node) {
  let view;
  app.workspace.iterateAllLeaves?.(leaf => {
    if (leaf.view?.file && leaf.view.containerEl?.contains(node)) view = leaf.view;
  });
  return view;
}

function regionSource(app, node, rect, text = "") {
  const view = viewUnderNode(app, node);
  const page = node?.closest?.(".page[data-page-number]");
  if (!page) return view?.file?.extension === "pdf" ? null : sourceFromView(view, text);
  const embed = page.closest(".internal-embed[src]");
  const embedded = embed && app.metadataCache?.getFirstLinkpathDest(embed.getAttribute("src").split("#")[0], view?.file?.path || "");
  const file = embed ? embedded : view?.file;
  const number = Number(page.getAttribute("data-page-number"));
  if (!/\.pdf$/i.test(file?.path || "") || !Number.isInteger(number) || number < 1) return null;
  const bounds = page.getBoundingClientRect();
  const source = { path: file.path, page: number };
  if (text) source.excerpt = text.trim().slice(0, 240);
  if (bounds.width && bounds.height) {
    const x = (v) => Math.round(Math.min(1, Math.max(0, (v - bounds.left) / bounds.width)) * 10000);
    const y = (v) => Math.round(Math.min(1, Math.max(0, (v - bounds.top) / bounds.height)) * 10000);
    source.box = [x(rect.left), y(rect.top), x(rect.right), y(rect.bottom)];
  }
  return source;
}

module.exports = { regionSource, sourceFromView };
