"use strict";

const fs = require("fs");
const { createHash } = require("crypto");
const { StringDecoder } = require("string_decoder");
const { tr } = require("../i18n/index.js");

const chunkSize = 1024 * 1024;
function changed() {
  return new Error(tr("The session file changed while it was being read", "会话文件在读取期间已发生变化"));
}

// LF cannot occur inside a UTF-8 sequence. Decode individual records directly
// from the buffer so a small message cannot retain a whole chunk of text.
// Only records straddling reads need a streaming decoder and partial strings.
function lineDecoder(accept) {
  const parts = [];
  let decoder;
  return {
    push(bytes) {
      let start = 0;
      for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, start)) {
        if (decoder) {
          parts.push(decoder.end(bytes.subarray(start, end)));
          accept(parts.join(""));
          parts.length = 0;
          decoder = null;
        } else {
          accept(bytes.toString("utf8", start, end));
        }
        start = end + 1;
      }
      if (start < bytes.length) {
        decoder ||= new StringDecoder("utf8");
        parts.push(decoder.write(bytes.subarray(start)));
      }
    },
    end() {
      if (decoder) accept(parts.join("") + decoder.end());
    }
  };
}

function readLinesSync(filePath, start, end, accept) {
  if (start >= end) return;
  const decoder = lineDecoder(accept);
  const buffer = Buffer.allocUnsafe(Math.min(end - start, chunkSize));
  const fd = fs.openSync(filePath, "r");
  try {
    while (start < end) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, end - start), start);
      if (!count) throw changed();
      decoder.push(buffer.subarray(0, count));
      start += count;
    }
    decoder.end();
  } finally {
    fs.closeSync(fd);
  }
}

// The asynchronous file reads also yield to input and painting between chunks.
// Never advance past the observed size: an append belongs to the next poll.
async function readLines(handle, start, end, accept, current) {
  if (start >= end) return current();
  const decoder = lineDecoder(accept);
  const buffer = Buffer.allocUnsafe(Math.min(end - start, chunkSize));
  while (start < end) {
    if (!current()) return false;
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, end - start), start);
    if (!bytesRead || !current()) return false;
    decoder.push(buffer.subarray(0, bytesRead));
    start += bytesRead;
  }
  decoder.end();
  return current();
}

// File identity alone misses truncate-and-regrow on the same inode. Sample
// the start and the old boundary before extending a cache. Retain no raw log
// bytes and never use this append hint as an integrity or permission check.
async function logBoundary(handle, size) {
  const hash = createHash("sha256");
  const length = Math.min(4096, size);
  const bytes = Buffer.allocUnsafe(length);
  for (const offset of new Set([0, size - length])) {
    if (!length) break;
    const result = await handle.read(bytes, 0, length, offset);
    if (result.bytesRead !== length) throw changed();
    hash.update(bytes);
  }
  return hash.digest("hex");
}

module.exports = { readLinesSync, readLines, logBoundary };
