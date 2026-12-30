"use strict";

const { pagePermissions } = require("../core/action-policy.js");
const { tr } = require("../i18n/index.js");

// All tools in this turn share the same refusal records. Address decisions
// are keyed by navigationAccess. A timeout closes every write path.
function sessionConfirmations(view, hooks, session) {
  const access = pagePermissions();
  let expired = false, refused = false;

  function confirmRequest(page, label, method, target, danger) {
    return session.confirm({title:tr("Submit form","提交表单"),target,detail:[label,method,target].filter(Boolean).join(" · "),
      danger,approve:tr("Allow once","允许一次")},page);
  }

  async function confirm(spec, page = null, kind = "activate") {
    if (!session.enhanced || expired || session.confirming || !session.current() || !view.confirmAction) return false;
    if (page ? access.blocked(page,{action:kind === "close" ? "close_tab" : "click"}) : refused) return false;
    hooks.setStatus?.(tr("Waiting for your choice", "等待你的选择"));
    let approved;
    session.confirming = true;
    try {
      approved = await view.confirmAction(spec,session.signal,session.current,() => {
        // A timeout is different from declining one item. No more writes
        // or confirmation cards while the user may be away.
        expired = refused = true;
        hooks.runCtx.vaultWriteDenied = true;
      });
    }
    finally { session.confirming = false; }
    if (session.current()) hooks.setStatus?.(tr("Running","运行中"));
    if (!approved) {
      if (page) access.deny(page,kind);
      else if (kind !== "address") refused = true;
    }
    return !expired && approved && session.current();
  }

  return {
    get refused() { return refused; },
    blocked: access.blocked, confirm, confirmRequest
  };
}

module.exports = { sessionConfirmations };
