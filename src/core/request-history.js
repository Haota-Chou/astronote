"use strict";

const { RUN_FAILED, tr } = require("../i18n/index.js");

// A different view may have appended turns while the note was being read.
function requestHistory(messages, question, study) {
  const end = question ? messages.indexOf(question) + 1 : messages.length;
  if (question && !end) throw new Error(tr("Run canceled", "已中止运行"));
  const from=study?.skipHistory ? end-1 : !study?.omitted && Number.isSafeInteger(study?.fold) ? Math.min(end-1,study.fold):0;
  return messages.slice(Math.max(0, from, end - 14), end).filter(m =>
    (!m._pendingDispatch || m === question) &&
    (m.role !== "assistant" || !RUN_FAILED.test(String(m.content || ""))));
}

module.exports = { requestHistory };
