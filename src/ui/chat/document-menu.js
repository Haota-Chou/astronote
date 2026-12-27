"use strict";

const { Menu, Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { copyText } = require("../clipboard.js");

// Use the file that was actually resolved when the menu opened. A menu may
// outlive an edit, deletion, vault rename or a completely new reply.
function documentMenu(view, event, link, target, resolve, sourcePath) {
  if (!Menu || !target) return;
  const selection = link.ownerDocument?.getSelection?.();
  if (selection && !selection.isCollapsed && selection.containsNode(link, true)) return;
  const { file, eState } = target;
  const path = file.path;
  const { workspace, fileManager } = view.app;
  const unavailable = () => new Notice(tr("Source unavailable", "来源不可用"));
  const menu = new Menu();
  const action = (label, icon, work) => menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(async () => {
    try {
      if (view._closed || !link.isConnected || file.path !== path || resolve()?.file !== file) return unavailable();
      await work();
    } catch (_) { unavailable(); }
  }));
  const open = leaf => leaf.openFile(file, { active: true, eState });
  action(tr("Open in new tab", "在新标签页打开"), "file-plus", () => open(workspace.getLeaf("tab")));
  action(tr("Open to the right", "在右侧打开"), "columns-2", () => {
    const leaf = workspace.getMostRecentLeaf?.(workspace.rootSplit);
    return open(leaf ? workspace.createLeafBySplit(leaf, "vertical") : workspace.getLeaf("split", "vertical"));
  });
  if (fileManager?.generateMarkdownLink) {
    menu.addSeparator();
    action(tr("Copy internal link", "复制内部链接"), "link", () => {
      const active = workspace.getActiveFile();
      const destination = active?.extension === "md" ? active.path : sourcePath;
      // Obsidian may generate a PDF embed with an empty alt label. A regular
      // link needs a visible name in Reading view, including in Markdown mode.
      const raw = fileManager.generateMarkdownLink(file, destination || "", eState.subpath || "");
      let text = raw.replace(/^!(?=\[)/, "");
      if (text.startsWith("[](")) {
        const label = file.name.replace(/[\\[\]<>*_`]/g, "\\$&");
        text = "[" + label + text.slice(1);
      }
      return copyText(text, tr("Could not copy this link.", "无法复制此链接。"));
    });
  }
  event.preventDefault();
  event.stopPropagation();
  menu.showAtMouseEvent(event);
}

module.exports = { documentMenu };
