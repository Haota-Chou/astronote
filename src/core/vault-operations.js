"use strict";

const { publicLocation } = require("./viewer.js");
const { protectedFolder } = require("./paths.js");

const readOps = ["state","cursor","layout","list","fulltext","read_many","attachments","history","diff"];
const changeOps = ["create","append","replace","move","rename","repair_links","attach","trash"];
const writeOps = [...changeOps,"preview","batch","rollback"];
const assetKinds = new Set("pdf docx pptx xlsx csv tsv doc ppt xls odt ods odp png jpg jpeg webp gif bmp avif mp3 wav ogg m4a mp4 webm txt md json".split(" "));
const transactionId = id => typeof id === "string" && /^\d{13}-[a-f0-9]{16}$/.test(id);
const extension = path => /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() || "";

const secret = /(?:password|passwd|passcode|set-cookie|cookie|authorization|(?:access|refresh|session|api)[ _-]?(?:token|key)|token|secret|session[_-]?id|密码|密钥|验证码|口令|私钥)["']?\s*[:=：]\s*\S+|\bbearer\s+[\w.~+/=-]{4,}|(?:sk|ghp|gho|github_pat|xoxb)[-_][\w-]{9,}|\bAKIA[A-Z0-9]{16}\b|eyJ[a-zA-Z0-9_-]{12,}\.|-----BEGIN [\w ]*PRIVATE KEY-----/i;

function privateText(value) { return typeof value === "string" && secret.test(value); }

function invalidNote(text) {
  return typeof text !== "string" || /[\u0000-\u0008\u000b\u000e-\u001f\u007f\ufffd]|^(?:%PDF-\d|GIF8[79]a|Rar!|SQLite format 3|!<arch>)/.test(text);
}

function safeSource(source) {
  if (typeof source !== "string") return "";
  const text = source.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ")
    .replace(/https?:\/\/[^\s]+/gi,publicLocation);
  return privateText(text) ? "" : text.slice(0,1024);
}

// Match a literal vault path, never a display alias or a Windows device/stream.
// Configuration names are checked again at access time with this vault's setting.
function plainVaultPath(value,configDir) {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069:*?"<>|]|^!?\[\[/.test(value) &&
    !/(?:^|[\\/])(?:passwords?|private[ _-]?keys?|credentials?|cookies?|密码库|密钥库|\.env)(?:[.\\/ _-]|$)/i.test(value) &&
    !privateText(value) && value.split(/[\\/]/).every(part => !!part && part.trim() === part && !part.startsWith(".") &&
      !part.endsWith(".") && !protectedFolder(part,configDir) &&
      !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i.test(part));
}

function operationFields(writable) {
  const path = {type:"string",description:"Exact vault-relative path. Use the full destination path, including extension, for to."};
  const transaction = {type:"string",description:"Use a transaction ID from history or the write result."};
  const text = {type:"string",maxLength:32000};
  return { revision:{type:"string",description:"Keep the revision from next when continuing a note."},
    within:{type:"integer",minimum:0,description:"Character cursor within the current file during fulltext continuation."},paths:{type:"array",items:path,minItems:1,maxItems:12},recursive:{type:"boolean"},transaction,
    ...(writable ? {to:path,changes:{type:"array",minItems:1,maxItems:24,items:{
      type:"object",additionalProperties:false,required:["action","path"],
      properties:{action:{type:"string",enum:changeOps},path,to:path,before:text,text}
    }}} : {}) };
}

function operationHelp(writable) {
  return "state, cursor and selection inspect the active note or PDF. With window access, layout returns split panes and visible geometry. " +
    "list(path?,recursive?,offset?) traverses folders. fulltext(query,path?,offset?) searches live note text. attachments(path?,offset?) lists media and inbound notes. " +
    "read_many(paths,page?,offset?,query?) reads up to 12 files. history(path?,offset?) lists local changes, diff(transaction,path?,offset?) shows changed lines. " +
    (writable ? "move(path,to) or rename(path,to) preserves extensions and repairs links. repair_links(path,to) retargets broken links from a missing path. attach(path,to) embeds an existing attachment in a note. " +
      "For related edits preview(changes), preview(ref,offset) for more files, then batch(ref), or batch(changes) to apply as one transaction. Each change is one file action. rollback(transaction) restores only unchanged results. Confirmed trash also supports attachments. " : "");
}

function validOperation(a) {
  const only = (...keys) => Object.keys(a).every(k => k === "action" || keys.includes(k));
  const has = key => Object.hasOwn(a,key);
  const text = v => typeof v === "string" && !!v && v.length <= 32000 && !/[\u0000\u202a-\u202e\u2066-\u2069]/.test(v);
  if (has("path") && !plainVaultPath(a.path)) return false;
  switch (a.action) {
    case "state": case "cursor": case "layout": return only();
    case "list": return only("path","recursive","offset") && (!has("recursive") || typeof a.recursive === "boolean");
    case "fulltext": return only("query","path","offset","within","revision") && !!a.query &&
      (!has("within") || Number.isSafeInteger(a.within) && a.within >= 0);
    case "read_many": return only("paths","page","offset","query") && Array.isArray(a.paths) &&
      a.paths.length > 0 && a.paths.length <= 12 && a.paths.every(p => plainVaultPath(p));
    case "attachments": case "history": return only("path","offset");
    case "diff": return only("transaction","path","offset") && transactionId(a.transaction);
    case "rollback": return only("transaction") && transactionId(a.transaction);
    case "move": case "rename": case "repair_links": case "attach":
      return only("path","to") && has("path") && plainVaultPath(a.to);
    case "trash": return only("path") && has("path");
    case "create": case "append": return only("path","text") && has("path") && text(a.text);
    case "replace": return only("path","text","before") && has("path") && text(a.text) && text(a.before);
    case "preview": case "batch":
      if (has("ref")) return (a.action === "batch" ? only("ref") : only("ref","offset")) &&
        typeof a.ref === "string" && /^p[1-9]\d{0,8}$/.test(a.ref);
      return only("changes") && Array.isArray(a.changes) && a.changes.length > 0 && a.changes.length <= 24 &&
        a.changes.every(c => c && typeof c === "object" && !Array.isArray(c) && Object.hasOwn(c,"action") &&
          changeOps.includes(c.action) && validOperation(c));
    default: return false;
  }
}

module.exports = { assetKinds, changeOps, extension, invalidNote, operationFields, operationHelp, plainVaultPath, privateText, readOps, safeSource, transactionId, validOperation, writeOps };
