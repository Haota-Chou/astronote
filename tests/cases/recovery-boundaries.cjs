"use strict";
const { test, assert, state, getView, simple } = require("../fixture.cjs");

function blocked() {
  const v = getView(), p = v.plugin, a = v.getCurrentConversation();
  const b = { ...a, id: "second", messages: [] };
  p.settings.conversationsByVendor.ollama.push(b);
  const calls = [];
  state.notices.length = 0;
  state.request = async req => { calls.push(req.body); return simple(); };
  const lock = () => { p.beforeWrite = async () => { throw Error("locked"); }; };
  const unlock = () => { p.beforeWrite = null; };
  const select = (c,text) => {
    p.settings.activeConversationByVendor.ollama = c.id;
    v.inputEl.value = text;
  };
  const reject = async c => {
    select(c, "held-" + c.id);
    await v.handleSend();
    await p._saveTail;
    assert.equal(v.queuePausedByConv.get(c.id), true);
    assert.equal(v.getQueueForConv(c.id).length, 1);
  };
  lock();
  return { v, p, a, b, lock, unlock, select, reject, calls };
}

test("a queued request past its preflight cannot dismiss a different failed draft", async () => {
  const { v, p, a, b, lock, unlock, select, reject, calls } = blocked();
  const reading = Promise.withResolvers(), release = Promise.withResolvers();
  v.app.vault.cachedRead = async () => { reading.resolve(); await release.promise; return "fixture"; };
  unlock();
  select(b, "other");
  assert.ok(v.enqueueCurrentDraft());
  const pending = v.resumeQueueForConv(b.id);
  await reading.promise;
  lock();
  await reject(a);
  const warning = p._draftNotice;
  assert.ok(warning);
  release.resolve();
  await pending;
  await p._saveTail;
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].includes("held-"));
  assert.equal(v.queuePausedByConv.get(a.id), true);
  assert.equal(p._draftNotice, warning);
  assert.equal(p._saveUnverified, true);
});

test("resuming one of two paused drafts preserves the shared warning until both start", async () => {
  const { v, p, a, b, reject, unlock, calls } = blocked();
  await reject(a);
  await reject(b);
  assert.equal(state.notices.length, 1);
  const warning = p._draftNotice;
  assert.ok(warning);
  unlock();
  await v.resumeQueueForConv(a.id);
  assert.equal(p._draftNotice, warning);
  assert.equal(calls.length, 1);
  assert.equal(v.getQueueForConv(b.id).length, 1);
  await v.resumeQueueForConv(b.id);
  assert.equal(p._draftNotice, null);
  assert.equal(calls.length, 2);
});

for (const action of ["remove", "edit", "clear", "delete"]) {
  test("releasing the last failed draft retires the notice / " + action, async () => {
    const { v, p, a, reject, calls, unlock } = blocked();
    await reject(a);
    const item = v.getQueueForConv(a.id)[0];
    assert.ok(p._draftNotice);
    unlock();
    v.inputEl.focus = () => {};
    if (action === "remove") v.removeQueuedItem(a.id, item.id);
    if (action === "edit") {
      v.editQueuedItem(a.id, item.id);
      assert.equal(v.inputEl.value, item.rawPrompt);
    }
    if (action === "clear") v.clearQueueForConv(a.id);
    if (action === "delete") await v.deleteConversationById(a.id);
    assert.equal(v.getQueueForConv(a.id).length, 0);
    assert.equal(calls.length, 0);
    assert.equal(p._draftNotice, null);
  });
}

test("failed readback followed by a rejected corrective write remains unverified", async () => {
  const { v, p, a, reject, unlock, lock, calls } = blocked();
  unlock();
  const read = p.loadData;
  p.loadData = async () => { lock(); throw Error("read failed"); };
  await reject(a);
  assert.ok(JSON.stringify(await read()).includes("_pendingDispatch"));
  assert.equal(p._saveUnverified, true);
  p.loadData = read;
  unlock();
  await p.saveSettings();
  assert.equal(p._saveUnverified, false);
  assert.ok(!JSON.stringify(await read()).includes("_pendingDispatch"));
  assert.equal(v.getQueueForConv(a.id).length, 1);
  assert.equal(calls.length, 0);
});

// Drive the card's own listeners, including restoration after a failed write.
function mount(v, key, submit) {
  const groups = {};
  function element(tag, options = {}) {
    const classes = new Set((options.cls || "").split(" "));
    const node = {
      value: "", isConnected: true, events: {}, classes, classList: { toggle() {} },
      createEl: element, createDiv: opts => element("div", opts), createSpan: opts => element("span", opts),
      setText(text) { this.text = text; }, empty() {}, addClass(c) { classes.add(c); },
      removeClass(c) { classes.delete(c); }, addEventListener(name, fn) { this.events[name] = fn; }
    };
    for (const c of classes) (groups[c] ||= []).push(node);
    return node;
  }
  v.renderQuestionCardElement(element("div"), { question: "Plan?", options: ["A","B"] }, submit, key);
  return { options: groups["mais-q-opt"], input: groups["mais-q-input"][0], confirm: groups["mais-q-btn-primary"][0], skip: groups["mais-q-btn-ghost"][0] };
}

test("single-choice resubmission retains the selection and sends the note only once", async () => {
  const { v, p, a, unlock, calls } = blocked();
  const msg = { role:"assistant", content:"Plan?" };
  a.messages.push(msg);
  let pending, submits = 0;
  const submit = result => {
    submits++;
    msg.questionAnswered = true;
    const rawPrompt = [...result.selected, result.note].filter(Boolean).join(" · ");
    pending = v.executeTurnPayload({ convId:a.id, vendorId:"ollama", rawPrompt, answerTo:msg });
  };
  let card = mount(v, msg, submit);
  card.input.value = "  add context  ";
  card.input.events.input();
  card.options[1].events.click();
  await pending;
  await p._saveTail;
  assert.equal(submits, 1);
  assert.equal(calls.length, 0);
  assert.equal(msg.questionAnswered, false);
  card = mount(v, msg, submit);
  assert.equal(card.input.value, "  add context  ");
  assert.ok(card.options[1].classes.has("is-selected"));
  unlock();
  await p.saveSettings();
  assert.equal(calls.length, 0);
  card.confirm.events.click();
  card.confirm.events.click();
  await pending;
  assert.equal(submits, 2);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("B · add context"));
});

test("a bare single choice submits immediately and skip does not send typed text", () => {
  const results = [], v = getView();
  const card = mount(v, {}, a => results.push(a));
  card.options[0].events.click();
  assert.equal(results.length, 1);
  assert.deepEqual(Array.from(results[0].selected), ["A"]);
  assert.equal(results[0].note, "");
  const other = mount(v, {}, a => results.push(a));
  other.input.value = "not submitted";
  other.skip.events.click();
  assert.equal(results.length, 2);
  assert.equal(results[1].skipped, true);
  assert.equal(results[1].note, "");
});

for (const mode of ["reordered", "write-then-throw", "stale-once", "rollback-not-written"]) {
  test("indeterminate draft followed by failed rollback keeps Retry save / " + mode, async () => {
    const { v, p, a, reject, calls, unlock } = blocked();
    unlock();
    const load = p.loadData, save = p.saveData, previous = await load();
    let writes = 0;
    p.saveData = async data => {
      if (++writes === 1) {
        await save(data);
        if (mode === "write-then-throw") throw Error("lost acknowledgement");
      } else if (mode !== "rollback-not-written") {
        throw Error("rollback rejected");
      }
    };
    p.loadData = async () => {
      const stored = await load();
      if (writes !== 1) return stored;
      if (mode === "reordered") return Object.fromEntries(Object.entries(stored).reverse());
      return previous;
    };
    await reject(a);
    assert.equal(writes, 2);
    assert.ok((await load()).conversationsByVendor.ollama[0].messages.at(-1)._pendingDispatch);
    assert.equal(p._saveUnverified, true);
    assert.equal(calls.length, 0);
    assert.equal(state.notices.length, 1);
    p.loadData = load;
    p.saveData = save;
    await p.saveSettings();
    assert.equal(p._saveUnverified, false);
    assert.equal((await load()).conversationsByVendor.ollama[0].messages.length, 0);
    assert.equal(v.getQueueForConv(a.id).length, 1);
    assert.equal(calls.length, 0);
  });
}
