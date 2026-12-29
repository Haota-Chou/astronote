"use strict";

const path = require("path");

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

// In an Obsidian table, the backslash belongs to the escaped column
// separator in an alias, not to the file name or the fragment.
function wikiTarget(body,table=false) {
  const split=body.indexOf("|");
  if(split<0)return body.trim();
  const escaped=body[split-1]==="\\";
  if(table && !escaped)return null;
  return body.slice(0,split-(escaped?1:0)).trim();
}

function wikiLocation(raw) {
  const match=/^!?\[\[([^[\]|]+(?:\|[^[\]|]+)?)\]\]$/.exec(raw);
  return match ? wikiTarget(match[1]) : null;
}

function linkedPath(value) {
  return typeof value === "string" && (/^!?\[\[/.test(value) || value.includes("#"));
}

// Only resolve an actual reference for a read/open action. Check the returned
// file path against the same vault, hidden-directory and disk guards as usual.
function vaultLocation(app,raw,source) {
  const wiki = wikiLocation(raw);
  if (!wiki && /^!?\[\[/.test(raw)) return null;
  if (!wiki && app.vault.getAbstractFileByPath(raw)) return {path:raw};
  const link = wiki || raw;
  const [name,fragment,...more] = link.split("#");
  if (!link || more.length || fragment === "" || /[:\\?\u0000-\u001f]|^\/|(?:^|\/)\./.test(name)) return null;
  const file = vaultLink(app,name,source);
  if (!file?.path || file.children) return null;
  const location = {path:file.path};
  if (fragment) {
    if (/\.pdf$/i.test(file.path)) {
      const match = /^page=([1-9]\d{0,5})(?:&(?:selection|rect|color)=[\w,.-]+)*$/.exec(fragment);
      if (!match || Number(match[1]) > 100000) return null;
      location.page = Number(match[1]);
    } else if (/\.md$/i.test(file.path) && fragment.trim()) location.heading = fragment.trim();
    else return null;
  }
  return location;
}

function noteRange(meta,anchor) {
  if (anchor.startsWith("^")) {
    const id = anchor.slice(1);
    if (!/^[\w-]+$/.test(id) || !meta?.blocks || !Object.hasOwn(meta.blocks,id)) return null;
    const pos = meta.blocks[id]?.position;
    return pos && {start:pos.start.line,end:pos.end.line+1};
  }
  const list = meta?.headings || [];
  const matches = list.filter(h => h.heading === anchor);
  if (matches.length !== 1) return null;
  const first = matches[0];
  const next = list.slice(list.indexOf(first)+1).find(h => h.level <= first.level);
  return {start:first.position.start.line,end:next?.position.start.line};
}

module.exports = { wikiTarget, wikiLocation, linkedPath, noteRange, vaultLink, vaultLocation };
