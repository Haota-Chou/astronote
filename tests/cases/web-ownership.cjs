"use strict";

const { test, assert, ctx } = require("../fixture.cjs");
const { sessionConfirmations } = ctx.bundledModules["application/session-confirmations.js"];
const { webTarget } = ctx.bundledModules["application/web-target.js"];

function fixture(confirmAction) {
  const session = { current: () => true, enhanced: true };
  const hooks = { runCtx: {} };
  const access = sessionConfirmations({confirmAction}, hooks, session);
  session.confirm = access.confirm;
  return { session, hooks, access };
}

test("two tools cannot raise overlapping confirmations and an answer after stop cannot authorize the move", async () => {
  let finish, shown = 0;
  const { session, access } = fixture(() => new Promise(resolve => { shown++; finish = resolve; }));
  const first = access.confirm({});
  assert.ok(session.confirming);
  assert.equal(await access.confirm({}), false);
  assert.equal(shown, 1);
  session.current = () => false;
  finish(true);
  assert.equal(await first, false);
  assert.equal(session.confirming, false);
  assert.equal(await access.confirm({}), false);
  assert.equal(shown, 1);
});

test("timeout stops future confirmations for contacts, tabs and the vault in the same turn", async () => {
  let shown = 0;
  const { access, hooks } = fixture(async (spec, signal, current, timeout) => {
    shown++;
    timeout();
    return true;
  });
  const page = { url: "https://example.test/work", guest: {} };
  assert.equal(await access.confirm({}, page), false);
  assert.equal(hooks.runCtx.vaultWriteDenied, true);
  assert.equal(access.refused, true);
  assert.equal(await access.confirm({}, null, "address"), false);
  assert.equal(await access.confirm({}, page, "close"), false);
  assert.equal(await access.confirm({}), false);
  assert.equal(shown, 1);
});

test("declining a form persists across page aliases and still permits observation", async () => {
  let shown = 0;
  const { access } = fixture(async () => { shown++; return false; });
  const page = { url: "https://example.test/work?q=1", guest: {} };
  const other = { url: "https://example.test/work#new", guest: {} };
  assert.equal(await access.confirmRequest(page, "Post", "POST", "example.test", true), false);
  assert.ok(access.blocked(other, { action: "press" }));
  assert.equal(await access.confirm({}, other), false);
  assert.equal(access.blocked(other, { action: "read" }), false);
  assert.equal(access.blocked(other, { action: "close_tab" }), false);
  assert.equal(shown, 1);
});

test("only the still-bound guest can advance a reader and rejected movement retires it", () => {
  const doc = {}, owner = {}, seen = [];
  const rootSplit = { containerEl: { ownerDocument: doc } };
  const guest = {
    isConnected: true, ownerDocument: doc, executeJavaScript() {}, addEventListener() {},
    removeEventListener() { throw Error("guest disposed"); }, getURL: () => "https://example.test/a"
  };
  const leaf = {
    getRoot: () => rootSplit, view: { getViewType: () => "webviewer", containerEl: { querySelector: () => guest } }
  };
  const view = {
    app: { workspace: { rootSplit } }, rootEl: { ownerDocument: doc },
    plugin: { settings: { vendors: {} } }, getCurrentConversation: () => owner
  };
  const page = { url: guest.getURL(), guest };
  const session = { current: () => true, tabs: { select: (_, p) => seen.push(p) } };
  const target = webTarget(view, session, { leaf, page }, () => {});
  const reader = target.attach(page, () => ({ current: target.observed, close: () => seen.push("closed") }));
  assert.ok(reader);
  const after = { url: "https://example.test/b", guest };
  guest.getURL = () => after.url;
  assert.equal(target.acceptMove({}, page, after), false);
  assert.equal(target.acceptMove(reader, page, { ...after, guest: {} }), false);
  assert.ok(target.acceptMove(reader, page, after));
  reader.navigationProblem = "unexpected_navigation";
  assert.equal(target.rejectMove(), "unexpected_navigation");
  assert.equal(target.boundPage(), null);
  assert.ok(target.diverted(guest));
  assert.equal(target.attach(after, () => reader), null);
  assert.equal(target.reader, null);
  target.detach();
  assert.deepEqual(seen, [after, "closed"]);
});
