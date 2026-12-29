"use strict";

const secret = /(?:password|passwd|passcode|Set-Cookie|Cookie|Authorization|(?:access|refresh|session|api)[ _-]?(?:token|key)|token|secret|session[_-]?id|密码|密钥|验证码|口令|私钥)["']?\s*[:=：]\s*\S+|\bbearer\s+[\w.~+/=-]{4,}|(?<![a-z0-9])(?:sk|ghp|gho|github_pat|xoxb)[-_][\w-]{9,}|\bAKIA[A-Z0-9]{16}\b|eyJ[a-zA-Z0-9_-]{12,}\.|-----BEGIN [\w ]*PRIVATE KEY-----/i;

function privateText(value) { return typeof value === "string" && secret.test(value); }

const adjacentSecret = /(?:验证码|驗證碼|校验码|校驗碼|动态码|動態碼|口令|密码|密碼|私钥|私鑰|银行卡号|身份證號|身份证号)(?:是|为|為)?[\s:=：\u200B-\u200D]*[A-Z0-9０-９_-]{3,}|\b(?:one[ .-]?time[ .-]?(?:pass)?code|otp|cvv|security code|verification code|passcode)(?: is)?[\s:=：\u200B-\u200D]*[0-9０-９]{3,}/i;

// The model can copy a context delimiter into a search parameter by mistake.
// Match complete internal markers, not ordinary words like "context" or "OTP".
// Apply at the web boundary only. A local file lookup has no network effect.
const envelope = /(?:astronote\s*\|\s*(?:context\s*[·.]\s*reference data only|user-authorized|browser turn)|\bend (?:astronote context|obsidian web viewer)\b)/i;
function privateOutbound(value) {
  if (typeof value !== "string") return false;
  const text = value.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g,"").replace(/\s+/g," ");
  return envelope.test(text) || secret.test(text) || adjacentSecret.test(text);
}

module.exports = { secret, privateText, adjacentSecret, privateOutbound };
