"use strict";

const { RUN_FAILED, tr } = require("../i18n/index.js");

// A different view may have appended turns while the note was being read.
function requestHistory(messages, question) {
  const end = question ? messages.indexOf(question) + 1 : messages.length;
  if (question && !end) throw new Error(tr("Run canceled", "已中止运行"));
  return messages.slice(Math.max(0, end - 14), end).filter(m =>
    (!m._pendingDispatch || m === question) &&
    (m.role !== "assistant" || !RUN_FAILED.test(String(m.content || ""))));
}

module.exports = { requestHistory };
