"use strict";
const { test, assert, View, ctx } = require("../fixture.cjs");
const { installViewMethods } = ctx.bundledModules["ui/shared/compose.js"];
const { sidebarActions } = ctx.bundledModules["ui/sidebar/actions.js"];

test("sidebar actions are bound once on the prototype and keep the host receiver", () => {
  class Panel { local() { return this; } }
  const action = (view, arg) => [view, arg];
  installViewMethods(Panel, [{ read() { return this; } }], { invoke: action });
  const a = new Panel(), b = new Panel(), arg = { data: "test" };
  assert.equal(a.invoke, b.invoke);
  assert.equal(a.invoke.name, "invoke");
  assert.equal(a.read(), a);
  assert.deepEqual(b.invoke(arg), [b, arg]);
  assert.equal(Object.prototype.propertyIsEnumerable.call(Panel.prototype, "invoke"), false);
  a.invoke = () => "changed";
  assert.equal(a.invoke(), "changed");
  assert.deepEqual(b.invoke(arg), [b, arg]);
  assert.throws(() => installViewMethods(Panel, [], { local: action }), /Duplicate method/);
  assert.throws(() => installViewMethods(Panel, [{ invoke() {} }]), /Duplicate method/);
});

test("registered actions expose the same method names and no private modules", () => {
  for (const [name, action] of Object.entries(sidebarActions)) {
    const descriptor = Object.getOwnPropertyDescriptor(View.prototype, name);
    assert.equal(typeof action, "function");
    assert.equal(descriptor.value.name, name);
    assert.equal(descriptor.enumerable, false);
    assert.equal(descriptor.writable, true);
  }
  assert.ok(sidebarActions.runCodexTurn);
  assert.ok(sidebarActions.renderLiveChoice);
  assert.equal(View.prototype.beginTurnRecord, undefined);
  assert.equal(View.prototype.webTarget, undefined);
});
