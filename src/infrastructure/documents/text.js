"use strict";

const { textLimit } = require("../../core/document.js");

// Unknown binary formats must never fall through to a replacement-character
// decoder. BOMs are authoritative. In their absence prefer strict UTF-8.
function signature(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0,16));
  if (/^%PDF-/.test(head)) return "pdf";
  if (/^PK[\x03\x05\x07][\x04\x06\x08]/.test(head)) return "zip";
  if (/^\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1/.test(head)) return "ole";
  if (/^\x89PNG\r\n\x1a\n/.test(head)) return "png";
  if (/^\xff\xd8\xff/.test(head)) return "jpeg";
  if (/^GIF8[79]a/.test(head)) return "gif";
  if (/^RIFF....WEBP/s.test(head)) return "webp";
  if (/^BM/.test(head) && bytes.length >= 26 && new DataView(bytes.buffer,bytes.byteOffset).getUint32(2,true) === bytes.length) return "bmp";
  if (/^....ftyp(?:avif|avis)/s.test(head)) return "avif";
  if (/^(?:MZ[\x00-\x9f]|\x7fELF|\x1f\x8b|Rar!|7z\xbc\xaf|RIFF|OggS|ID3[\x01-\x04]|....ftyp|SQLite format 3\x00|\x00asm|\x1aE\xdf\xa3)/s.test(head)) return "binary";
  return "";
}

function looksWide(bytes) {
  if (bytes.length % 2 || bytes.length < 4) return "";
  const pairs = Math.min(2048,bytes.length / 2);
  let even = 0, odd = 0;
  for (let i = 0; i < pairs; i++) {
    if (!bytes[2*i]) even++;
    if (!bytes[2*i+1]) odd++;
  }
  if (odd >= pairs * .2 && odd >= 2 && even === 0) return "utf-16le";
  if (even >= pairs * .2 && even >= 2 && odd === 0) return "utf-16be";
  return "";
}

function decodeText(bytes) {
  if (!bytes.length || signature(bytes)) throw Error();
  let encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" :
    bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : looksWide(bytes) || "utf-8";
  let text;
  try { text = new TextDecoder(encoding,{fatal:true}).decode(bytes); }
  catch (_) {
    if (encoding !== "utf-8" || bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) throw Error();
    text = new TextDecoder("gb18030",{fatal:true}).decode(bytes);
    // GB18030 is a heuristic for older Chinese spreadsheets, not a
    // catch-all single-byte encoding that would accept arbitrary bytes.
    if (!/[\p{Script=Han}]/u.test(text)) throw Error();
    encoding = "gb18030 (inferred)";
  }
  if (text.length > textLimit || /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f\ufffd]/.test(text)) throw Error();
  return {text,encoding};
}

function textSource(kind,bytes) {
  const {text,encoding} = decodeText(bytes);
  if (kind !== "txt" && /^\s*<(?:\?xml|!doctype|html|head|body|script|form|svg|div|title)\b/i.test(text)) throw Error();
  return {kind, count:1, encoding, layout:kind === "txt" ? "reflowed text" : "reconstructed table",
    text:() => text};
}

module.exports = { decodeText, signature, textSource };
