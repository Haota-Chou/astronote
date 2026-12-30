"use strict";

// Both native protocols use newline-delimited JSON over the child pipes.
// Decode across UTF-8 boundaries. Never treat stderr as a protocol message.
function consumeLines(child, read, fail, ended) {
  const limit = 32 * 1024 * 1024;
  let tail = "", terminated = false;
  const accept = text => {
    if (text.length > limit) throw Error("Oversized CLI frame.");
    if (text.trim()) read(text);
  };
  const failure = error => { terminated = true; fail(error); };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data",chunk=>{
    if (terminated) return;
    try {
      const lines = (tail + chunk).split("\n");
      tail = lines.pop();
      if (tail.length > limit) throw Error("Oversized CLI frame.");
      for (const line of lines) accept(line);
    } catch (error) { failure(error); }
  });
  child.stdin.on("error",failure);
  child.stdout.on("error",failure);
  child.stderr.on("error",failure);
  child.on("error",failure);
  child.on("close",code=>{
    if (terminated) return;
    terminated = true;
    try {
      if (tail.trim()) accept(tail);
      ended(code);
    } catch (error) { failure(error); }
  });
}

function closeChild(child) {
  try { child.stdin.end(); } catch (_) { /* Pipe already closed. */ }
  if (child.exitCode == null && !child.killed) {
    try { child.kill(); } catch (_) { /* Process may already have exited. */ }
  }
}

module.exports = { consumeLines, closeChild };
