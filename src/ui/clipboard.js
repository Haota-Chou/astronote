"use strict";

const { Notice, setIcon } = require("obsidian");
const { tr } = require("../i18n/index.js");

async function copyText(text, failure, { inline = false } = {}) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    new Notice(failure);
    return false;
  }
  if (!inline) new Notice(tr("Copied to clipboard", "已复制到剪贴板"));
  return true;
}

function copyReply(text, options) {
  return copyText(text, tr("Copy failed. Select the reply and copy it manually.", "复制失败，请选中回复后手动复制。"), options);
}

function replyCopyButton(parent, msg) {
  const label = tr("Copy", "复制");
  const title = tr("Copy response", "复制回复内容");
  const copied = tr("Copied", "已复制");
  const button = parent.createEl("button", {
    cls: "mais-action-btn mais-reply-copy",
    attr: { type: "button", title, "aria-label": label }
  });
  const icon = button.createSpan({ cls: "mais-reply-icon" });
  const words = button.createSpan({ cls: "mais-reply-label", attr: { "data-reserve": copied } });
  const caption = words.createSpan({ text: label });
  const status = parent.createSpan({ cls: "mais-copy-status", attr: { role: "status", "aria-atomic": "true" } });
  setIcon(icon, "copy");

  const win = button.ownerDocument.defaultView;
  let timer, pending = false;
  const reset = () => {
    button.classList.remove("is-copied");
    button.title = title;
    setIcon(icon, "copy");
    words.setAttribute("data-reserve", copied);
    caption.textContent = label;
    status.textContent = "";
  };
  button.addEventListener("click", async () => {
    if (pending) return;
    pending = true;
    if (timer != null) {
      win.clearTimeout(timer);
      timer = null;
      reset();
    }
    button.setAttribute("aria-busy", "true");
    try {
      const ok = await copyReply(msg.content || "", { inline: true });
      if (!ok || !button.isConnected) return;
      setIcon(icon, "check");
      button.classList.add("is-copied");
      words.setAttribute("data-reserve", label);
      caption.textContent = copied;
      button.title = status.textContent = tr("Copied to clipboard", "已复制到剪贴板");
      timer = win.setTimeout(() => {
        timer = null;
        if (button.isConnected) reset();
      }, 1600);
    } finally {
      pending = false;
      button.removeAttribute("aria-busy");
    }
  });
  return button;
}

module.exports = { copyReply, copyText, replyCopyButton };
