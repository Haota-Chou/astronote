"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");

function imageAttachment(dataUrl, name, source) {
  const raw = String(dataUrl || "");
  const m = raw.match(/^data:([^;]+);base64,(.*)$/);
  if (!m) {
    new Notice(tr("Invalid image data", "无效的图片数据"));
    return;
  }
  if (m[2].length > Math.ceil(10 * 1024 * 1024 / 3) * 4) {
    new Notice(tr("Image exceeds 10 MiB", "图片超过 10 MiB"));
    return;
  }
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind: "image",
    name,
    source,
    mediaType: m[1] || "image/png",
    base64: m[2],
    dataUrl: raw
  };
}

function quoteAttachment({ text, sourcePath, lineInfo, source, vaultNote, sectionTitle, web, truncated }) {
  const clean = String(text || "").trim();
  if (!clean) return;
  return {
    id: `quote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind: "quote",
    ...(vaultNote && { vaultNote: true }),
    ...(vaultNote && sectionTitle && { sectionTitle }),
    ...(web?.selection && { web: { host:web.host, title:"", selection:true } }),
    ...((clean.length > 6000 || truncated) && { truncated: true }),
    source,
    sourcePath: sourcePath || "",
    lineInfo: lineInfo || (source?.page ? "p. " + source.page : source?.line ? "L" + source.line : ""),
    text: clean.length > 6000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", clean.slice(0, 6000).replace(/[\uD800-\uDBFF]$/, "")) : clean
  };
}

module.exports = { imageAttachment, quoteAttachment };
