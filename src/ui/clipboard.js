"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../i18n/index.js");

async function copyText(text, failure) {
  try {
    await navigator.clipboard.writeText(text);
    new Notice(tr("Copied to clipboard", "已复制到剪贴板"));
    return true;
  } catch {
    new Notice(failure);
    return false;
  }
}

function copyReply(text) {
  return copyText(text, tr("Copy failed. Select the reply and copy it manually.", "复制失败，请选中回复后手动复制。"));
}

module.exports = { copyReply, copyText };
