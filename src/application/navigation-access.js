"use strict";

const { tr } = require("../i18n/index.js");
const { entryUrl } = require("../core/web-entry.js");
const { loopbackOrigin, sideEffectUrl } = require("../core/web-address.js");
const { publicLocation, problem } = require("../core/viewer.js");

// Separate authority from parsing. A link or model argument is never a grant.
// Approval covers one exact origin in this turn. Denials also cover aliases
// for the same local port, so another tool cannot repeat a rejected request.
function navigationAccess(session) {
  const allowed = new Set(), denied = new Set(), writes = new Set();
  const key = url => loopbackOrigin(url) ? "loopback:"+ (url.port || (url.protocol === "https:" ? "443" : "80")) : url.origin;
  function blocked(raw) {
    try { return denied.has(key(new URL(raw))); }
    catch (_) { return true; }
  }
  async function authorize(raw) {
    if (!session.current()) return problem("stopped");
    const enhanced = session.webEnhanced;
    const dest = entryUrl(raw,enhanced,enhanced);
    if (!dest) return problem("restricted");
    const url = new URL(dest), local = loopbackOrigin(dest);
    if (denied.has(key(url))) return problem("denied");
    if ((local || url.protocol === "http:" || url.port) && !allowed.has(url.origin)) {
      if (!enhanced) return problem("restricted");
      const ok = await session.confirm({
        title: local ? tr("Connect to a local service?", "连接本机服务？") : tr("Open this service?", "打开此服务？"),
        target:url.origin,
        detail:tr("Allow this address and port for this turn. Pages can expose private data to the model. Submissions still need your approval.", "仅本轮允许此地址和端口。网页可能向模型透露私人数据。提交仍会单独确认。"),
        approve:tr("Allow for this turn", "允许本轮访问")
      },null,"address");
      if (!session.current()) return problem("stopped");
      if (!ok) { denied.add(key(url)); return problem("denied"); }
      allowed.add(url.origin);
    }
    if (sideEffectUrl(dest)) {
      if (!enhanced) return problem("restricted");
      const id = key(url)+url.pathname;
      if (writes.has(id)) return problem("submitted");
      writes.add(id);
      const ok = await session.confirm({
        title:tr("This link may change data", "此链接可能更改数据"),target:url.origin,
        detail:publicLocation(url.href),danger:true,approve:tr("Allow once","允许一次")
      },null,"address");
      if (!ok) return problem("denied");
    }
    return session.current() ? null : problem("stopped");
  }
  return {authorize,blocked,deny:raw=>denied.add(key(new URL(raw))),granted:origin=>allowed.has(origin)};
}

module.exports = { navigationAccess };
