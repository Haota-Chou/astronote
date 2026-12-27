"use strict";

const { MarkdownView } = require("obsidian");

function openMarkdown(app, file) {
  const matches = (view) => view?.file === file && view?.editor;
  const active = app.workspace.getActiveViewOfType?.(MarkdownView);
  if (matches(active)) return active;
  return app.workspace.getLeavesOfType?.("markdown").map(l => l.view).find(matches) || null;
}

module.exports = { openMarkdown };
