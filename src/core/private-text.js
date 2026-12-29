"use strict";

const secret = /(?:password|passwd|passcode|Set-Cookie|Cookie|Authorization|(?:access|refresh|session|api)[ _-]?(?:token|key)|token|secret|session[_-]?id|密码|密钥|验证码|口令|私钥)["']?\s*[:=：]\s*\S+|\bbearer\s+[\w.~+/=-]{4,}|(?<![a-z0-9])(?:sk|ghp|gho|github_pat|xoxb)[-_][\w-]{9,}|\bAKIA[A-Z0-9]{16}\b|eyJ[a-zA-Z0-9_-]{12,}\.|-----BEGIN [\w ]*PRIVATE KEY-----/i;

function privateText(value) { return typeof value === "string" && secret.test(value); }

module.exports = { secret, privateText };
