"use strict";

const secret = /(?:password|passwd|passcode|Set-Cookie|Cookie|Authorization|(?:access|refresh|session|api)[ _-]?(?:token|key)|token|secret|session[_-]?id|密码|密钥|验证码|口令|私钥)["']?\s*[:=：]\s*\S+|\bbearer\s+[\w.~+/=-]{4,}|(?<![a-z0-9])(?:sk|ghp|gho|github_pat|xoxb)[-_][\w-]{9,}|\bAKIA[A-Z0-9]{16}\b|eyJ[a-zA-Z0-9_-]{12,}\.|-----BEGIN [\w ]*PRIVATE KEY-----/i;

function privateText(value) { return typeof value === "string" && secret.test(value); }

const adjacentSecret = /(?:验证码|驗證碼|校验码|校驗碼|动态码|動態碼|口令|密码|密碼|私钥|私鑰|银行卡号|身份證號|身份证号)(?:是|为|為)?[\s:=：\u200B-\u200D]*[A-Z0-9０-９_-]{3,}|\b(?:one[ .-]?time[ .-]?(?:pass)?code|otp|cvv|security code|verification code|passcode)(?: is)?[\s:=：\u200B-\u200D]*[0-9０-９]{3,}/i;

// The model can copy a context delimiter into a search parameter by mistake.
// Match complete internal markers, not ordinary words like "context" or "OTP".
// Apply at the web boundary only. A local file lookup has no network effect.
const envelope = /(?:astronote\s*\|\s*(?:context\s*[·.]\s*reference data only|user-authorized|browser turn)|\bend (?:astronote context|obsidian web viewer)\b)/i;
function normalize(value) {
  return value.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g,"").replace(/\s+/g," ");
}

// Recognize credentials, not topical words such as token, OAuth or OTP.
// A pasted HTTP header, assigned password, OTP or signing key is never a query.
const assigned = /(?:^|[^a-z0-9_])(?:password|passwd|passcode|pwd|(?:access|refresh|session|api|auth)[ _-]?(?:token|key)|token|secret|client_secret|session[_-]?id|otp|cookie|set-cookie|authorization|one[ -]?time[ -]?code|verification[ -]?code|密码|密碼|密钥|密鑰|验证码|驗證碼|口令|私钥|私鑰)["']?\s*[:=：]\s*\S+/i;
const keyMaterial = /(?:^|[^a-z0-9])(?:(?:sk|ghp|gho|github_pat|xoxb)[-_][\w-]{8,}|AKIA[A-Z0-9]{16}\b|eyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]+|\bbearer\s+[\w.~+/=-]{4,})|-----BEGIN [\w ]*PRIVATE KEY-----/i;
function privateOutbound(value) {
  if (typeof value !== "string") return false;
  const text = normalize(value);
  return assigned.test(text) || keyMaterial.test(text) || adjacentSecret.test(text) ||
    /(?:密码|密碼|口令|验证码|驗證碼|密钥|密鑰|私钥|私鑰)\s*[:=：]\s*\S+/.test(text);
}

function unsafeTransmission(value) {
  if (typeof value !== "string") return false;
  let text = value;
  for (let i=0; i<=4; i++) {
    if (privateOutbound(text) || envelope.test(normalize(text))) return true;
    if (!/%[a-f\d]{2}/i.test(text)) break;
    try { text = decodeURIComponent(text.replace(/%(?![a-f\d]{2})/gi,"%25")); }
    catch (_) { return true; }
  }
  return false;
}

module.exports = { secret, privateText, adjacentSecret, privateOutbound, unsafeTransmission };
