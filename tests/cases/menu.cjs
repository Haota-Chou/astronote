"use strict";

const { test, assert, getView } = require("../fixture.cjs");

// Minimal event targets. Real keyboard traversal is exercised in the host.
function panel() {
  const doc = { activeElement: null, body: {} };
  const element = (tag, name = "") => {
    const listeners = new Map(), classes = new Set(name.split(" "));
    return {
      tag, name, ownerDocument: doc, isConnected: true, children: [],
      classList: {
        add: key => classes.add(key),
        remove: key => classes.delete(key),
        contains: key => classes.has(key)
      },
      setAttribute(key, value) { this[key] = value; },
      addEventListener(key, callback) { listeners.set(key, callback); },
      remove() { this.isConnected = false; },
      scrollIntoView() {},
      focus() { doc.activeElement = this; },
      contains(target) {
        return this.isConnected && (this === target || this.children.some(child => child.contains(target)));
      },
      emit(type, overrides = {}) {
        return listeners.get(type)?.({ target: this, preventDefault() {}, stopPropagation() {}, ...overrides });
      }
    };
  };
  const view = getView();
  const root = view.activePopoverEl = element("div");
  view.createPopElement = (parent, tag, name) => {
    const item = element(tag, name);
    parent.children.push(item);
    return item;
  };
  const calls = [];
  const add = opts => view.createPopItem(root, {
    title: "Sample", onClick: () => calls.push("select"), onDelete: () => calls.push("delete"), ...opts
  });
  return { view, doc, root, calls, add };
}

test("a menu choice ignores IME confirmation, held keys and events from child controls", () => {
  const { add, calls } = panel();
  const row = add(), disabled = add({ disabled: true, onDelete: null });
  for (const event of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { target: {} }]) {
    row.emit("keydown", { key: "Enter", ...event });
  }
  disabled.emit("click");
  disabled.emit("keydown", { key: " " });
  assert.deepEqual(calls, []);
  row.emit("keydown", { key: " " });
  assert.deepEqual(calls, ["select"]);
});

test("the trash action is independent, defaults to cancel and cannot run after dismissal", async () => {
  const { root, view, doc, calls, add } = panel();
  const row = add();
  const group = root.children[0], del = group.children[1];
  assert.equal(row.contains(del), false);
  del.emit("click");
  const prompt = group.children.at(-1);
  const [cancel, remove] = prompt.children.at(-1).children;
  assert.equal(doc.activeElement, cancel);
  prompt.emit("keydown", { key: "Escape" });
  assert.equal(doc.activeElement, del);
  await remove.emit("click");
  assert.deepEqual(calls, []);
  del.emit("click");
  const next = group.children.at(-1).children.at(-1).children[1];
  view.activePopoverEl = null;
  await next.emit("click");
  assert.deepEqual(calls, []);
});

test("a second pointer event cannot delete a chat or deliver confirmation twice", async () => {
  const { root, calls, add } = panel();
  add({ warning: "Unsaved" });
  const group = root.children[0];
  group.children[1].emit("click");
  const button = group.children.at(-1).children.at(-1).children[1];
  await button.emit("click", { detail: 2 });
  assert.deepEqual(calls, []);
  await Promise.all([button.emit("click"), button.emit("click")]);
  assert.deepEqual(calls, ["delete"]);
});
