"use strict";

const { Menu, Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { lineDestination } = require("../../core/line-links.js");
const { openReplyDocument } = require("./open-document.js");
const { copyText } = require("../clipboard.js");

// Generate the label and syntax using Obsidian's preferences. Disambiguate
// only when its native link would reopen a different file or lose a literal %.
function internalLink({ fileManager, metadataCache }, file, from, subpath) {
  const raw = fileManager.generateMarkdownLink(file, from, subpath);
  let text = raw.replace(/^!(?=\[)/, "");
  const wiki = text.startsWith("[[") && text.endsWith("]]");
  const name = metadataCache.fileToLinktext?.(file, from, wiki);
  if (name) {
    let target = name;
    const resolve = path => metadataCache.getFirstLinkpathDest(path, from);
    if (resolve(name) !== file && resolve("./" + name) === file) target = "./" + name;
    if (wiki && target !== name && text === "[[" + name + subpath + "]]") {
      text = "[[" + target + subpath + "]]";
    } else if (!wiki) {
      const suffix = "](" + (name + subpath).replace(/ /g, "%20") + ")";
      if (text.endsWith(suffix)) {
        // A single unmatched parenthesis can end a Markdown link early.
        const escaped = (target + subpath).replace(/[% ()]/g, c => "%" + c.charCodeAt(0).toString(16));
        text = text.slice(0, -suffix.length) + "](" + escaped + ")";
      }
    }
  }
  // A regular PDF link needs a visible label in Reading view.
  if (text.startsWith("[](")) {
    const label = file.name.replace(/[\\[\]<>*_`]/g, "\\$&");
    text = "[" + label + text.slice(1);
  }
  return text;
}

// Use the file that was actually resolved when the menu opened. A menu may
// outlive an edit, deletion, vault rename or a completely new reply.
function documentMenu(view, event, link, target, resolve, sourcePath,preview) {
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
  const open = leaf => openReplyDocument(view, leaf, file, eState);
  if(target.panelPage)action(tr("Open preview","打开预览"),"file-search",()=>preview(target));
  else {
    action(tr("Open in new tab", "在新标签页打开"), "file-plus", () => open(workspace.getLeaf("tab")));
    action(tr("Open to the right", "在右侧打开"), "columns-2", () => {
      const leaf = workspace.getMostRecentLeaf?.(workspace.rootSplit);
      return open(leaf ? workspace.createLeafBySplit(leaf, "vertical") : workspace.getLeaf("split", "vertical"));
    });
  }
  if (fileManager?.generateMarkdownLink) {
    menu.addSeparator();
    const lineTarget = () => Number.isSafeInteger(eState.line)
      ? lineDestination(view.app.metadataCache.getFileCache?.(file), eState.line) : null;
    const copy = sidebarOnly => {
      const active = workspace.getActiveFile();
      const destination = active?.extension === "md" ? active.path : sourcePath;
      const line = lineTarget();
      if (sidebarOnly && !line?.precise) return unavailable();
      const anchor = sidebarOnly ? line.precise : line?.anchor || eState.subpath || "";
      const linkText = internalLink(view.app, file, destination || "", anchor);
      // A native file link cannot guarantee a line jump. Keep the coordinate
      // visible outside the link, without mutating the note to add a block ID.
      const text = line && !anchor ? linkText + " · " + line.label : linkText;
      return copyText(text, tr("Could not copy this link.", "无法复制此链接。"));
    };
    action(tr("Copy internal link", "复制内部链接"), "link", () => copy(false));
    const line = lineTarget();
    if (!line?.anchor && line?.precise) {
      action(tr("Copy line link for Astronote", "复制行链接到 Astronote"), "text-cursor-input", () => copy(true));
    }
  }
  event.preventDefault();
  event.stopPropagation();
  menu.showAtMouseEvent(event);
}

module.exports = { documentMenu, internalLink };
