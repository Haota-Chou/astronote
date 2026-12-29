"use strict";

const path = require("path");
const { plainVaultPath } = require("../vault-operations.js");
const { assertTarget, failure } = require("./vault.js");

const posix = path.posix;
const withoutMd = name => name.replace(/\.md$/i,"");

function wikiTarget(name) {
  if (/[[\]#^|]/.test(name)) throw failure("link","This path cannot be represented safely as an Obsidian link.");
  return name;
}

function rawDestination(raw,name,dest,source) {
  if (/^!?\[\[/.test(raw)) {
    const start = raw.indexOf("[[")+2;
    const end = raw.slice(start).search(/[#|\]]/);
    assertTarget(end > 0 && raw.slice(start,start+end).trim() === name);
    const value = /\.md$/i.test(name) ? dest : withoutMd(dest);
    return raw.slice(0,start)+wikiTarget(value)+raw.slice(start+end);
  }
  const md = /^!?\[[\s\S]*?\]\(\s*<?/.exec(raw);
  assertTarget(!!md);
  const start = md[0].length, rest = raw.slice(start);
  const end = md[0].endsWith("<") ? rest.search(/[>#]/) : rest.search(/#|\s+["'(]|\s*\)$/);
  assertTarget(end > 0);
  const rel = posix.relative(posix.dirname(source),dest);
  const encoded = rel.split("/").map(s=>encodeURIComponent(s).replaceAll("(","%28").replaceAll(")","%29")).join("/");
  return raw.slice(0,start)+encoded+rest.slice(end);
}

function oldMatch(name,source,repairs) {
  const candidate = posix.normalize(posix.join(posix.dirname(source),name));
  const matches = [...repairs.keys()].filter(old => {
    const paths = [old,withoutMd(old)];
    return paths.includes(name) || paths.includes(candidate) ||
      !name.includes("/") && paths.some(p => posix.basename(p) === name);
  });
  if (matches.length > 1) throw failure("ambiguous","More than one missing file matches this link. Resolve it first.");
  return matches.length ? repairs.get(matches[0]) : null;
}

// Only operate on actual Obsidian link tokens. Code blocks, labels, titles,
// fragments and unrelated links that share a basename are left intact.
function linkEdits(app,file,moves,repairs) {
  const meta = app.metadataCache.getFileCache(file);
  const next = moves.get(file.path) || file.path;
  const edits = [];
  for (const ref of [...(meta?.links || []),...(meta?.embeds || []),...(meta?.frontmatterLinks || [])]) {
    const name = ref.link?.split("#",1)[0]?.trim();
    if (!name || /^[/\\]|[:\u0000-\u001f]/.test(name)) continue;
    const current = app.metadataCache.getFirstLinkpathDest(name,file.path);
    if (current && !plainVaultPath(current.path,app.vault.configDir)) continue;
    let dest = current ? moves.get(current.path) : oldMatch(name,file.path,repairs);
    if (!dest && current && posix.dirname(next) !== posix.dirname(file.path)) dest = current.path;
    if (!dest) continue;
    const raw = ref.original;
    assertTarget(typeof raw === "string" && raw.length > 0);
    const text = rawDestination(raw,name,dest,next);
    if (text !== raw) edits.push({raw,text,start:ref.position?.start?.offset,frontmatter:!ref.position && !!ref.key});
  }
  return edits;
}

function patchLinks(before,edits) {
  const changes = [];
  const front = edits.some(e=>e.frontmatter) && /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(before)?.[0];
  for (const edit of edits) {
    const {raw,text} = edit;
    let at = edit.start;
    if (edit.frontmatter) {
      at = front ? front.indexOf(raw) : -1;
      assertTarget(at >= 0 && at === front.lastIndexOf(raw));
    }
    assertTarget(Number.isSafeInteger(at) && at >= 0 && before.slice(at,at+raw.length) === raw);
    changes.push({at,end:at+raw.length,text});
  }
  let out = before, boundary = before.length;
  for (const {at,end,text} of changes.sort((a,b)=>b.at-a.at)) {
    assertTarget(end <= boundary);
    out = out.slice(0,at)+text+out.slice(end);
    boundary = at;
  }
  return out;
}

module.exports = { linkEdits, patchLinks, wikiTarget };
