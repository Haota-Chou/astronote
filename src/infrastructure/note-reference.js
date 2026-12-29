"use strict";

const { plainVaultPath, privateText, invalidNote } = require("../core/vault-operations.js");
const { inspectPath } = require("./storage/vault-path.js");

function referenceFile(vault,file) {
  return !!(file && !file.children && (!file.extension || file.extension.toLowerCase() === "md") &&
    /\.md$/i.test(file.path) && plainVaultPath(file.path,vault.configDir) &&
    (!vault.getAbstractFileByPath || vault.getAbstractFileByPath(file.path) === file));
}

// A user-selected note is a separate grant from the working directory. Capture
// the original vault/file, never resolve it against a later active workspace.
async function readNoteReference(view,file,current) {
  const {app} = view, {vault} = app;
  if (!referenceFile(vault,file)) return null;
  const name = file.path, root = vault.adapter?.getBasePath?.();
  const allowed = () => current() && app === view.app && vault === app.vault && file.path === name &&
    referenceFile(vault,file) && root === vault.adapter?.getBasePath?.();
  const verify = async () => {
    if (!allowed()) return false;
    if (!root) return true;
    const stat = await inspectPath(root,name.replaceAll("\\","/"),false,ok => {
      if (!ok) throw new Error("Unverified note path.");
    });
    return !!stat && allowed();
  };
  try {
    if (!await verify()) return null;
    const content = await vault.cachedRead(file);
    if (!await verify() || invalidNote(content) || privateText(content)) return null;
    return content;
  } catch (_) { return null; }
}

module.exports = { referenceFile, readNoteReference };
