"use strict";

const { clean, canRemember, safeText } = require("./state.js");

const privateInput=/(?:口令|账户|账号|验证码|密码|令牌|access token|password|otp|account number|verification code)|(?:[a-zA-Z]:[\\/]|\\\\|[^\s@]@[^\s@]+\.\w{2,})|(?:\b\d[ -]?){11,}/i;
function eligible(s,text,max) {
  return safeText(text,max) && !privateInput.test(text) && canRemember(s.j.data,text);
}
function safeStatement(s,text,max=480) {
  return eligible(s,text,3200)?clean(text,max):"";
}

// Extract only user-written declarations. Reject the whole message on a
// privacy match, before selecting any sentence. Keep line breaks so a quoted
// example or hypothetical question cannot absorb an unrelated correction.
// This never replaces the actual user message, nor does it grant authority.
function declaredText(s,raw) {
  if(!eligible(s,raw,65536))return "";
  const rows=[];
  let fence="",comment=false;
  for(const line of raw.split(/\r\n?|\n/)) {
    if(comment) {
      if(line.includes("-->"))comment=false;
      continue;
    }
    if(fence) {
      const end=/^ {0,3}(\x60{3,}|~{3,})\s*$/.exec(line)?.[1];
      if(end && end.startsWith(fence))fence="";
      continue;
    }
    if(/^\s*>/.test(line))continue;
    fence=/^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1] || "";
    if(fence)continue;
    if(line.includes("<!--")) {
      comment=!line.slice(line.indexOf("<!--")+4).includes("-->");
      continue;
    }
    const text=line.trim().replace(/^(?:[-*+]|\d{1,4}[.)、]|#{1,6})\s+/,"");
    if(!text)continue;
    for(const clause of text.split(/(?<=[。！？!?；;])/)) {
      const value=clause.trim();
      // Never turn a clipped conditional or the left side of a correction
      // into a confirmed statement. Other complete sentences remain usable.
      if(value && value.length<=880)rows.push(value);
    }
  }
  return rows.join("\n");
}

module.exports = { safeStatement, declaredText };
