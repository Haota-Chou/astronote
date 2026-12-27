"use strict";

const fs = require("fs");

async function readSessionLines(filePath, maxBytes = 524288, offset = 0) {
  let handle;
  try {
    handle = await fs.promises.open(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, offset);
    return buf.toString("utf8", 0, bytesRead).split(/\r?\n/);
  } catch (_) {
    return [];
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// Keep I/O bounded even when years of CLI history are present.
async function forEachSessionFile(files, visit) {
  const batchSize = 16;
  for (let i = 0; i < files.length; i += batchSize) {
    await Promise.all(files.slice(i, i + batchSize).map(visit));
  }
}

function readTailTextUtf8(filePath, maxBytes = 1048576) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  try {
    const stat = fs.statSync(filePath);
    if (!stat.size) return "";
    if (stat.size <= maxBytes) {
      return fs.readFileSync(filePath, "utf8");
    }
    const fd = fs.openSync(filePath, "r");
    try {
      const readLen = Math.min(stat.size, maxBytes);
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, stat.size - readLen);
      let str = buf.toString("utf8", 0, bytesRead);
      const firstNl = str.indexOf("\n");
      if (firstNl !== -1) str = str.slice(firstNl + 1);
      return str;
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return "";
  }
}

module.exports = { forEachSessionFile, readSessionLines, readTailTextUtf8 };
