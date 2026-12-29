"use strict";
const { promptWithNote } = require("../fixture.cjs");
const { test, assert, getView, state, simple, toolsCall, mockFs, noop } = require("../fixture.cjs");

for (const vendor of ["ollama", "claude"]) {
  test(vendor + " stops before disclosing file data if read permission changes during a tool read", async t => {
    const v = getView(), s = v.plugin.settings, sent = [];
    s.activeVendor = vendor;
    s.vendors[vendor].mode = "api";
    s.vendors[vendor].apiKey = "fixture";
    s.permissionMode = "read-only";
    s.includeActiveNote = false;
    const previous = mockFs.promises.readFile;
    let reads = 0;
    mockFs.promises.readFile = async () => {
      reads++;
      s.permissionMode = "chat-only";
      return "temporary sample content";
    };
    t.after(() => { mockFs.promises.readFile = previous; });
    state.request = async opts => {
      sent.push(opts.body);
      if (vendor === "claude") return {status: 200, json: {content: sent.length > 1 ? [{type:"text",text:"OK"}] :
        [{type:"tool_use", id:"read", name:"read_file", input:{path:"Sample.md"}}]}};
      return sent.length === 1 ? toolsCall("read_file") : simple();
    };
    await v.handleSend();
    assert.equal(reads, 1);
    assert.equal(sent.length, 1);
    assert.ok(!JSON.stringify(v.getCurrentConversation().messages).includes("temporary sample content"));
    assert.equal(v.getCurrentConversation().messages.at(-1).sources?.length || 0, 0);
  });
}

test("a refused write after a downgrade never forwards the old note or workspace", async () => {
  const v = getView(), requests = [];
  state.request = async opts => {
    requests.push(opts.body);
    v.plugin.settings.permissionMode = "chat-only";
    return requests.length === 1 ? toolsCall("write_file") : simple();
  };
  await v.handleSend();
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[1], /FAKE NOTE|First|Sample.md|write_file/);
});

for (const vendor of ["kimi", "antigravity"]) {
  test(vendor + " partial output and nonzero exit remains a failed turn", async () => {
    const v = getView(), s = v.plugin.settings;
    s.activeVendor = vendor;
    s.vendors[vendor].mode = "cli";
    s.permissionMode = "read-only";
    v.spawnCliCommand = async (bin, args, cwd, input, onLine) => {
      onLine(JSON.stringify(vendor === "kimi" ? { role: "assistant", content: "PARTIAL" } :
        {event:"step_update", step_update:{step_type:"agent_response",text_delta:"PARTIAL"}}));
      return { code: 1, stdout: "", stderr: "sensitive diagnostic" };
    };
    await v.handleSend();
    const conv = v.getCurrentConversation();
    assert.ok(conv._lastLocalErrorAt > 0);
    assert.match(conv.messages.at(-1).content, /执行失败/);
    assert.match(conv.messages.at(-1).content, /PARTIAL/);
    assert.doesNotMatch(conv.messages.at(-1).content, /sensitive diagnostic/);
  });
}

test("a stale or truncated native log cannot remove local turns, citations or attachments", () => {
  const v = getView(), conv = v.getCurrentConversation();
  const items = ["a", "b", "c", "d"].map((content, i) => ({role:i%2?"assistant":"user", content}));
  conv.messages = items.map(m => ({...m}));
  conv.messages[2].attachments = [{text:"quote"}];
  conv.messages[3].sources = [{path:"local.md"}];
  const local = structuredClone(conv.messages);
  for (const page of [items.slice(0,2), items.slice(2), [{role:"user",content:"old"}]]) {
    v.reconcileMessagesFromSnapshot(conv, page);
    assert.equal(JSON.stringify(conv.messages), JSON.stringify(local));
  }
  v.reconcileMessagesFromSnapshot(conv, [...items.slice(2), {role:"user",content:"more"}]);
  assert.deepEqual(Array.from(conv.messages,m=>m.content), ["a","b","c","d","more"]);
  assert.equal(conv.messages[3].sources[0].path,"local.md");
});

test("identical question text in a new turn is not marked answered", () => {
  const v = getView(), conv = v.getCurrentConversation();
  const q = { role: "assistant", content: "choose", questionSpec: {question: "same"} };
  conv.messages = [{...q,questionAnswered:true,questionAnswerSummary:"yes"}];
  v.reconcileMessagesFromSnapshot(conv, [q, {role:"user",content:"again"}, q]);
  assert.equal(conv.messages[0].questionAnswerSummary,"yes");
  assert.ok(!conv.messages[2].questionAnswered);
});

async function captureCard(v) {
  const el = new Proxy({}, {get: (t,k) => t[k] || (() => el)});
  const saved = v.renderMessages;
  v.messagesEl = el;
  v.cancelProgressiveReveal = noop;
  let answer;
  v.renderQuestionCardElement = (_el, _s, cb) => { answer = cb; return el; };
  await Object.getPrototypeOf(v).renderMessages.call(v);
  v.renderMessages = saved;
  assert.equal(typeof answer, "function");
  return answer;
}

for (const skip of [true, false]) {
  test("question " + (skip ? "skip" : "answer") + " leaves a retryable card and paused queue on save error", async () => {
    const v = getView(), c = v.getCurrentConversation();
    const msg = {role:"assistant", content:"choose", questionSpec:{question:"Pick"}};
    c.messages.push(msg);
    v.enqueueCurrentDraft();
    v.queuePausedByConv.set(c.id, true);
    const answer = await captureCard(v);
    let sent = 0;
    state.request = async () => { sent++; return simple(); };
    state.notices.length = 0;
    v.plugin.beforeWrite = async () => { throw Error("simulated"); };
    await answer({selected:["alpha"], skipped:skip, note:""});
    assert.equal(sent, 0);
    assert.ok(!msg.questionAnswered);
    assert.equal(v.queuePausedByConv.get(c.id), true);
    assert.equal(v.getQueueForConv(c.id).length, 1);
    assert.equal(c.messages.length, 1);
    assert.ok(state.notices.length > 0);
  });
}
test("answer is reserved before saving so a second click or new message cannot overtake it", async () => {
  const v = getView(), c = v.getCurrentConversation(), pending = Promise.withResolvers();
  c.messages.push({role:"assistant", content:"choose", questionSpec:{question:"Pick"}});
  const answer = await captureCard(v), sent = [];
  state.request = async opts => { sent.push(promptWithNote(opts)); return simple(); };
  v.plugin.beforeWrite = () => pending.promise;
  const payload = {selected:["alpha"], skipped:false, note:""};
  const first = answer(payload), duplicate = answer(payload);
  v.inputEl.value = "later";
  const later = v.handleSend();
  pending.resolve();
  await Promise.all([first,duplicate,later]);
  await require("../fixture.cjs").idle(v);
  assert.equal(sent.length, 2);
  assert.match(sent[0], /alpha/);
  assert.equal(sent[1], "later");
});

test("native reconciliation preserves separated exchanges and extends the original thread",()=>{
  const v=getView(),conv=v.getCurrentConversation();
  const log=["main","done","more","checked"].map((content,i)=>({role:i%2?"assistant":"user",content}));
  const isolated=[{role:"user",content:"temporary",_contextFree:true},{role:"assistant",content:"answer",_contextFree:true}];
  conv.messages=[...log.slice(0,2),...isolated,...log.slice(2)];
  const extra=[{role:"user",content:"new"}];
  v.reconcileMessagesFromSnapshot(conv,[...log,...extra]);
  assert.deepEqual(Array.from(conv.messages,m=>m.content),["main","done","temporary","answer","more","checked","new"]);
  assert.equal(conv.messages[2],isolated[0]);assert.equal(conv.messages[3],isolated[1]);
  v.reconcileMessagesFromSnapshot(conv,log.slice(0,2));
  assert.equal(conv.messages.length,7);
});

for(const grant of ["enabled","revoked","isolated"])test("card follow-up binds current grants without carrying approvals: "+grant,async()=>{
  const v=getView(),conv=v.getCurrentConversation();
  const msg={role:"assistant",content:"ask",questionSpec:{question:"Next?"}};
  conv.messages.push(msg);
  if (grant==="isolated") msg._contextFree=true;
  const options=v.plugin.settings;
  Object.assign(options,{autoBrowseWeb:true,enhancedActions:true,activeWorkspace:"X:\\Vault"});
  v.getVaultBasePath=()=>options.activeWorkspace;
  const respond=await captureCard(v);
  if (grant==="revoked") options.autoBrowseWeb=false;
  const calls=[];
  let reads=0;
  v.app.vault.cachedRead=async()=>{reads++;return "bound reply note";};
  state.request=async opts=>{calls.push(JSON.parse(opts.body));return simple();};
  await respond({selected:["continue"],skipped:false,note:""});
  assert.equal(calls.length,1);
  const names=calls[0].tools.map(t=>t.function.name);
  for(const name of ["obsidian_browser","obsidian_vault"])assert.equal(names.includes(name),grant==="enabled");
  assert.equal(reads,grant==="isolated"?0:1);
  assert.equal(calls[0].messages.at(-1).content.includes("bound reply note"),grant!=="isolated");
  assert.equal(!!conv.messages.at(-1)._contextFree,grant==="isolated");
});
