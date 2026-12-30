"use strict";

const { unsafeTransmission } = require("./private-text.js");
const { documentKind } = require("./document.js");

// URL syntax and credential checks are separate from authorization to navigate.
// Reading a link, including a loopback link, does not grant a network request.
const invalid = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\]/;
const localNames = new Set(["localhost","127.0.0.1","[::1]"]);
const privateName = /(?:^|\.)(?:local|lan|localhost|localdomain|home|internal|intranet|arpa|onion|invalid|nip\.io|sslip\.io)$/i;
const authHost = /(?:^|\.)(?:login|signin|idp|passport|sso|accounts|wallet|bank)\./i;
const authRoute = /(?:^|\/)(?:sso|sign[-_]?(?:in|out)|log[-_]?(?:in|on|out|off)|checkout|billing|payment|captcha|unsubscribe|password|登录|登入|登出|注销)(?:$|[./?#])/i;
const binary = /\.(?:zip|gz|tar|rar|7z|exe|msi|dmg|apk|bin|vbs|lnk|scr|xlsm|docm|pptm|mp[34]|mov|webm|mkv|avi)(?:[/?#]|$)/i;
const writeRoute = /^(?:delete|remove|erase|destroy|purchase|buy|pay|transfer|unsubscribe|unenroll|删除|退课|购买|支付|转账)$/i;
const encoded = /%[a-f\d]{2}/i;

function decodeText(input) {
  let value = input;
  for (let i=0; i<4 && encoded.test(value); i++) {
    const next = decodeURIComponent(value.replace(/%(?![a-f\d]{2})/gi,"%25"));
    if (next === value) break;
    value = next;
  }
  return value;
}

function loopbackOrigin(raw) {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) && localNames.has(url.hostname) ? url.origin : "";
  } catch (_) { return ""; }
}

function sideEffectUrl(raw) {
  const url = new URL(raw);
  const parts = decodeText(url.pathname).split("/").filter(Boolean);
  if (parts.some(s=>writeRoute.test(s))) return true;
  for (const [k,v] of url.searchParams)
    if (/^(?:do|action|op|act|operation)$/i.test(k) && writeRoute.test(decodeText(v))) return true;
  return false;
}

// Keep a manual grant on its own origin. Automatic navigation can also follow
// ordinary public links. Service ports are checked by the per-turn grant.
function webAddress(raw, services = false, documents = false, base) {
  if (typeof raw !== "string" || raw.length > 8192 || invalid.test(raw) || !raw.trim() || raw.trim() === "#") return null;
  if (!base && (!/^https?:\/\/[^/\s]/i.test(raw) || /\s/.test(raw))) return null;
  try {
    const url = new URL(raw,base);
    const {hostname,protocol,origin,href} = url;
    if (!/^https?:$/.test(protocol) || url.username || url.password || href.length > 8192 || base && href === base.href) return null;
    const same = base?.origin === origin;
    if (localNames.has(hostname)) {
      if (!services && !same) return null;
      // Avoid alternate numeric and encoded spellings that obscure a local address.
      if (/^(?:https?:)?\/\//i.test(raw.trim()) &&
          !/^(?:https?:)?\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:$|[/?#])/i.test(raw.trim())) return null;
    } else {
      if ((!services && !same && (protocol !== "https:" || url.port)) ||
          !/^[a-z0-9.-]+\.(?:[a-z]{2,}|xn--[a-z\d-]+)$/i.test(hostname) ||
          privateName.test(hostname) || authHost.test(hostname)) return null;
    }
    const path = decodeText(url.pathname);
    const text = decodeText(url.pathname + url.search + url.hash);
    if (invalid.test(text) || encoded.test(text) || authRoute.test(text) ||
        /(?:^|[?&#=])\s*(?:javascript|file|data|obsidian|vbscript):|https?:\/\/[^/?#\s]*@/i.test(text)) return null;
    // Ordinary tokenization topics and code/key parameters are not credentials.
    // Keep OAuth responses, signed session material and actual secret assignments out.
    const inspect = documentKind(href) ? text : text.replace(/([?&#])token=[a-z]{1,15}(?=[&#]|$)/gi,"$1");
    if (unsafeTransmission(inspect.replace(/\+/g," ")) ||
        /[?&#](?:ticket|csrf|xsrf|sid|authkey|access_token|refresh_token|sessionid|auth_token|sig|signature|id_token|client_secret)=./i.test(text) ||
        /[?&#]code=/i.test(text) && /[?&#](?:state|redirect_uri|client_id|code_verifier)=/i.test(text)) return null;
    // A source browser serves ordinary HTML even when the path ends in
    // an executable script suffix. Direct script downloads stay excluded.
    const source = /\/(?:blob|tree|src|browse|commit|files?)\//i.test(path) &&
      /(?:^|\.)(?:github\.com|gitlab\.com|bitbucket\.org|gitee\.com|codeberg\.org|sourceforge\.net|dev\.azure\.com)$/i.test(hostname) ||
      /\/-\/(?:blob|tree)\//i.test(path);
    if (!source && /\.(?:js|cmd|bat|ps1)(?:[/?#]|$)/i.test(path)) return null;
    if (binary.test(path) || !documents && /\.(?:pdf|docx?|pptx?|xlsx?|csv)(?:[/?#]|$)/i.test(path) ||
        /\.(?:doc|ppt|xls)$/i.test(path) && !documentKind(href)) return null;
    return href;
  } catch (_) { return null; }
}

module.exports = { loopbackOrigin, sideEffectUrl, webAddress };
