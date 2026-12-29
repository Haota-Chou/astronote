"use strict";

const { test, assert, state, ctx } = require("../fixture.cjs");
const { replyCopyButton } = ctx.bundledModules["ui/clipboard.js"];

function setup(t) {
  const writes = [], timers = new Map();
  const win = {
    setTimeout(cb, delay) { timers.set(cb, delay); return cb; },
    clearTimeout(cb) { timers.delete(cb); }
  };
  const before = ctx.navigator;
  const notices = state.notices.length;
  ctx.navigator = { clipboard: {
    writeText(text) {
      return new Promise((resolve, reject) => writes.push({ text, resolve, reject }));
    }
  } };
  t.after(() => {
    if (before) ctx.navigator = before;
    else delete ctx.navigator;
    state.notices.splice(notices);
  });
  function child({ cls, text, attr } = {}) {
    const el = {
      cls, textContent: text || "", children: [], attributes: { ...attr }, isConnected: true,
      ownerDocument: { defaultView: win }, classList: new Set(),
      createSpan(opts) { const span = child(opts); this.children.push(span); return span; },
      createEl(tag, opts) { return this.createSpan(opts); },
      addEventListener(name, cb) { this[name] = cb; },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; }
    };
    el.classList.remove = el.classList.delete;
    return el;
  }
  const bar = child();
  const button = replyCopyButton(bar, { content: "A\n\n原文🙂" });
  const words = button.children[1];
  const labels = () => [words.attributes["data-reserve"], words.children[0].textContent].sort();
  return { writes, timers, button, notices, status: bar.children[1], labels };
}

test("reply copy keeps a single pending write and announces success without changing its label width", async t => {
  const { writes, timers, button, notices, status, labels } = setup(t);
  const before = labels();
  assert.equal(status.attributes.role, "status");
  const pending = button.click();
  await button.click();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].text, "A\n\n原文🙂");
  assert.equal(button.attributes["aria-busy"], "true");
  assert.equal(status.textContent, "");
  assert.equal(timers.size, 0);
  writes[0].resolve();
  await pending;
  assert.equal(button.attributes["aria-busy"], undefined);
  assert.ok(button.classList.has("is-copied"));
  assert.ok(status.textContent);
  assert.equal(state.notices.length, notices);
  assert.deepEqual(labels(), before);
  const [cb] = timers.keys();
  assert.ok(timers.get(cb) >= 1000);
  cb();
  assert.equal(status.textContent, "");
  assert.ok(!button.classList.has("is-copied"));
  assert.deepEqual(labels(), before);
});

test("a repeat write that fails clears the previous success and reports the native failure", async t => {
  const { writes, timers, button, notices, status } = setup(t);
  const first = button.click();
  writes[0].resolve();
  await first;
  const second = button.click();
  assert.equal(timers.size, 0);
  assert.equal(status.textContent, "");
  writes[1].reject(new Error("test permission denied"));
  await second;
  assert.equal(state.notices.length, notices + 1);
  assert.equal(button.attributes["aria-busy"], undefined);
  assert.ok(!button.classList.has("is-copied"));
});

test("a finished copy from a closed chat never paints a confirmation on a new message", async t => {
  const { writes, timers, button, notices, status } = setup(t);
  const pending = button.click();
  button.isConnected = false;
  writes[0].resolve();
  await pending;
  assert.equal(timers.size, 0);
  assert.equal(status.textContent, "");
  assert.equal(state.notices.length, notices);
});

test("composer availability follows nonempty drafts and attachments without disabling stop", () => {
  const { autoResizeTextarea } = ctx.bundledModules["ui/sidebar/composer.js"].sidebarComposerMethods;
  const control = () => ({
    empty: true, disabled: "true", changes: 0,
    get classList() {
      return {
        contains: key => key === "is-empty" && this.empty,
        toggle: (key, on) => {
          assert.equal(key, "is-empty");
          this.empty = on;
        }
      };
    },
    setAttribute(key, value) {
      this.changes++;
      assert.equal(key, "aria-disabled");
      this.disabled = value;
    }
  });
  const input = { value: "", style: { removeProperty() {} }, scrollHeight: 33 };
  const view = {
    inputEl: input, pendingAttachments: [], sendBtnEl: control(), steerBtnEl: control(),
    stopBtnEl: { setAttribute() { throw Error("stop must stay available"); } }
  };
  const step = (text, disabled, updates) => {
    input.value = text;
    autoResizeTextarea.call(view);
    for (const button of [view.sendBtnEl, view.steerBtnEl]) {
      assert.equal(button.empty, disabled);
      assert.equal(button.disabled, String(disabled));
      assert.equal(button.changes, updates);
    }
  };
  step("  \n", true, 0);
  step("问", false, 1);
  step("问题", false, 1);
  view.pendingAttachments.push({ name: "一次观测.pdf" });
  step("", false, 1);
  view.pendingAttachments.pop();
  step("", true, 2);
});
