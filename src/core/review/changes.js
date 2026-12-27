"use strict";

const { tr } = require("../../i18n/index.js");

function changedFileError() {
  return new Error(tr("The target changed. Review it again.", "目标已更改，请重新预览。"));
}

// Trim matching ends, then use a bounded LCS. On large rewrites show the entire changed
// middle as deletions and additions instead of allocating a quadratic matrix.
function lineChanges(before, after) {
  const lines = (s) => s === "" ? [] : s.split("\n");
  const a = lines(before), b = lines(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const rows = [];
  let i = start, j = start;
  const emit = (op) => {
    const oldLine = op === "+" ? null : ++i;
    const newLine = op === "-" ? null : ++j;
    rows.push({ op, oldLine, newLine, text: oldLine === null ? b[j - 1] : a[i - 1] });
  };
  for (let k = Math.max(0, start - 3); k < start; k++) {
    rows.push({ op: " ", oldLine: k + 1, newLine: k + 1, text: a[k] });
  }
  const n = endA - start, m = endB - start, stride = m + 1;
  if (n && m && (n + 1) * stride <= 1000000) {
    const dp = new Uint32Array((n + 1) * stride);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        const pos = x * stride + y;
        dp[pos] = a[start + x] === b[start + y] ? 1 + dp[pos + stride + 1] : Math.max(dp[pos + 1], dp[pos + stride]);
      }
    }
    while (i < endA && j < endB) {
      const pos = (i - start) * stride + (j - start);
      emit(a[i] === b[j] ? " " : dp[pos + stride] >= dp[pos + 1] ? "-" : "+");
    }
  }
  while (i < endA) emit("-");
  while (j < endB) emit("+");
  while (i < Math.min(a.length, endA + 3)) emit(" ");
  return rows;
}

function editorPlan(editor, mode, insertion) {
  const before = editor.getValue();
  const from = editor.posToOffset(editor.getCursor("from"));
  const to = editor.posToOffset(editor.getCursor("to"));
  const start = mode === "replace" ? from : to;
  const text = mode === "after" && from !== to ? "\n\n" + insertion : insertion;
  return { before, after: before.slice(0, start) + text + before.slice(to), start, end: to, text };
}

// Use a single editor transaction, keeping the native Undo command intact.
function applyEditorPlan(editor, plan) {
  if (editor.getValue() !== plan.before) throw changedFileError();
  editor.replaceRange(plan.text, editor.offsetToPos(plan.start), editor.offsetToPos(plan.end));
}

module.exports = { applyEditorPlan, changedFileError, editorPlan, lineChanges };
