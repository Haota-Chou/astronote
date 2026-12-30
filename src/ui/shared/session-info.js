"use strict";

const { tr } = require("../../i18n/index.js");

function sessionInfo({sessionAction,reusedNote}) {
  const title = sessionAction==="reuse" ? tr("Continuing in the same process","沿用当前会话进程") :
    sessionAction==="resume" ? tr("Restored the previous session","已恢复原会话") :
    sessionAction==="start" ? tr("New session","新会话") : "";
  return [title, reusedNote ? tr("Unchanged note omitted","笔记无变化，本轮未重发") : ""].filter(Boolean).join(" · ");
}

module.exports={ sessionInfo };
