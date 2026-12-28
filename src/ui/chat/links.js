"use strict";

const path = require("path");
const { Keymap, Notice } = require("obsidian");
const { openReplyDocument } = require("./open-document.js");
const { documentMenu } = require("./document-menu.js");
const { previewNote } = require("./preview.js");
const { quoteDocument } = require("../../core/sources.js");
const { allowedNote } = require("../../core/note-mentions.js");
const { protectedFolder } = require("../../core/paths.js");
const { tr } = require("../../i18n/index.js");

const documentExtension = /^(md|pdf|canvas|png|jpe?g|gif|webp|bmp|avif)$/i;

// Prefer an explicit citation. Otherwise only the automatic note actually
// sent in this turn can set the base. A file mentioned by the model or found
// by a search tool should never take over relative paths.
function replyOrigin(vault, attachments, activePath, sources) {
  const notes = new Set();
  for (const att of Array.isArray(attachments) ? attachments : []) {
    const source = quoteDocument(att, vault.configDir);
    if (source && /\.md$/i.test(source.path)) notes.add(source.path);
  }
  if (!notes.size && Array.isArray(sources)) {
    const attached = sources.find(s => s?.attachedNote === true && !s.external && typeof s.path === "string");
    if (attached) notes.add(attached.path);
  }
  if (!notes.size) return activePath;
  if (notes.size > 1) return notes.has(activePath) ? activePath : "";
  const [name] = notes;
  const file = vault.getAbstractFileByPath(name);
  return file?.path === name && allowedNote(file, vault.configDir) ? name : "";
}

// Obsidian can write a source-relative link without "./". A qualified name
// must match the root or the actual source folder, never just a path suffix.
function vaultLink({ vault, metadataCache }, name, sourcePath) {
  if (!name) return sourcePath && vault.getAbstractFileByPath(sourcePath);
  const exact = p => {
    const match = vault.getAbstractFileByPath(p);
    return match && !match.children ? match : vault.getAbstractFileByPath(p + ".md");
  };
  const parent = sourcePath && path.posix.dirname(sourcePath);
  if (/^\.{1,2}\//.test(name)) {
    if (!parent) return null;
    const joined = path.posix.join(parent, name);
    return joined.split("/").includes("..") ? null : exact(joined);
  }
  if (name.split("/").includes("..")) return null;
  const root = exact(name);
  const local = parent && parent !== "." && exact(parent + "/" + name);
  if (root && local && metadataCache.fileToLinktext) {
    // "Data/Run" can point at different files in relative and absolute mode.
    const matches = f => metadataCache.fileToLinktext(f, sourcePath, !/\.md$/i.test(name)) === name;
    if (matches(local) && !matches(root)) return local;
  }
  if (name.includes("/")) return root || local;
  return metadataCache.getFirstLinkpathDest(name, sourcePath) || root || local;
}

// Some Markdown targets containing a bare '%' are returned as escaped external
// paths. Accept only a local document spelling, never a scheme or query.
function escapedVaultLink(href) {
  if (!href.includes("%25")) return false;
  const name = href.split("#", 1)[0];
  return !/^(?:\/|%2f|%5c)/i.test(name) && !/[:?\\]|%3a|%3f/i.test(name) &&
    name.includes(".") && documentExtension.test(name.slice(name.lastIndexOf(".") + 1));
}

// MarkdownRenderer already decodes internal links. Desktop paths, on the other
// hand, are rendered as external URIs even when they point into this vault.
function documentTarget(app, raw, sourcePath, internal) {
  const { vault, metadataCache } = app;
  const hash = raw.indexOf("#");
  const decode = value => internal ? value : decodeURIComponent(value);
  let name = decode(hash < 0 ? raw : raw.slice(0, hash)).replace(/\\/g, "/");
  let subpath = hash < 0 ? "" : decode(raw.slice(hash));
  if (/[\0\r\n]/.test(name + subpath)) return null;
  const location = name.match(/\.md:(\d+)(?::\d+)?$/i);
  if (location) name = name.slice(0, location.index + 3);
  const fileUri = /^file:/i.test(name);
  if (fileUri) {
    if (!/^file:\/\/\/(?!\/)/i.test(name)) return null;
    name = name.slice(7);
  }
  if (/^\/[a-z]:\//i.test(name)) name = name.slice(1);
  const blocked = p => p.split("/").some(part => protectedFolder(part, vault.configDir));
  if (blocked(name) || name.startsWith("//")) return null;

  let file;
  if (fileUri || path.isAbsolute(name) || /^[a-z]:\//i.test(name)) {
    const root = vault.adapter?.getBasePath?.() || vault.adapter?.basePath;
    if (!root || !path.isAbsolute(name) || name.split("/").includes("..")) return null;
    const rel = path.relative(root, name).replace(/\\/g, "/");
    if (!rel || path.isAbsolute(rel) || /^\.{2}(?:\/|$)/.test(rel) || rel.includes(":")) return null;
    file = vault.getAbstractFileByPath(rel);
  } else {
    if (name.includes(":")) return null;
    file = vaultLink(app, name, sourcePath);
  }

  // Open a concrete, already indexed document. Following arbitrary link text
  // could create a missing note or hand unsupported files to an external app.
  if (!file || file.children || blocked(file.path) || vault.getAbstractFileByPath(file.path) !== file ||
      !documentExtension.test(file.extension)) return null;
  if (subpath === "#") subpath = "";
  if (file.extension.toLowerCase() === "pdf" && subpath) {
    const page = subpath.match(/^#page=([1-9]\d*)(?:&.*)?$/);
    if (!page || !Number.isSafeInteger(Number(page[1]))) return null;
  }
  // Preserve a real heading named L42 if the note has one.
  const marker = /^#L([1-9]\d*)$/i.exec(subpath);
  if (marker && file.extension.toLowerCase() === "md" &&
      !metadataCache.getFileCache?.(file)?.headings?.some(h => h.heading === subpath.slice(1))) subpath = "";
  const line = Number(location?.[1] || marker?.[1]);
  const eState = !subpath && Number.isSafeInteger(line) && line > 0 ? { line: line - 1 } : { subpath };
  return { file, eState };
}

// Keep context actions, previews and left-click navigation on the same resolver.
// The host retains ownership of ordinary web links and other protocols.
function replyDocument(app, link, sourcePath) {
  if (!link) return null;
  const internal = link.getAttribute("data-href");
  const href = internal ?? link.getAttribute("href");
  if (!href) return null;
  if (internal == null && !/^(?:file:|[a-z]:(?:[\\/]|%5c|%2f)|[\\/])/i.test(href) && !escapedVaultLink(href)) return null;
  return () => {
    if (link.getAttribute("data-href") !== internal || (internal == null && link.getAttribute("href") !== href)) return null;
    try { return documentTarget(app, href, sourcePath, internal != null); }
    catch (_) { return null; }
  };
}

function bindReplyLinks(view, body, sourcePath) {
  const { app } = view;
  // Let the core Page preview plugin apply its own modifier and enablement settings.
  body.addEventListener("mouseover", event => {
    const link = event.target.closest?.("a[href], a.internal-link[data-href]");
    if (!link || link.contains(event.relatedTarget)) return;
    const target = replyDocument(app, link, sourcePath)?.();
    if (target?.file.extension.toLowerCase() !== "md" || target.file.path.includes("#")) return;
    previewNote(view, event, link, target.file, target.eState.subpath, sourcePath);
  });
  body.addEventListener("contextmenu", event => {
    if (event.defaultPrevented) return;
    const link = event.target.closest?.("a[href]");
    const resolve = replyDocument(app, link, sourcePath);
    if (resolve) documentMenu(view, event, link, resolve(), resolve, sourcePath);
  }, true);
  const follow = async event => {
    if (event.defaultPrevented || (event.type === "auxclick" ? event.button !== 1 : event.button !== 0)) return;
    const resolve = replyDocument(app, event.target.closest?.("a[href]"), sourcePath);
    if (!resolve) return;
    event.preventDefault();
    event.stopPropagation();
    const unavailable = () => new Notice(tr("Cannot open this document. Check its path in this vault.", "无法打开文档，请检查它在当前库中的路径。"));
    try {
      const target = resolve();
      if (!target) return unavailable();
      const mode = event.button === 1 ? "tab" : Keymap.isModEvent(event);
      await openReplyDocument(view, app.workspace.getLeaf(mode), target.file, target.eState);
    } catch (_) { unavailable(); }
  };
  body.addEventListener("click", follow, true);
  body.addEventListener("auxclick", follow, true);
}

module.exports = { bindReplyLinks, replyOrigin };
