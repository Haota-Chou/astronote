"use strict";

const { test, assert, getView, state, noop, response, I, mockFs } = require("../fixture.cjs");
const { runWithWeb } = require("../../src/application/execution/cli-web.js");

const sid = "bf89572a-0755-45df-818e-5925e95d04c8";

test("a resumed Codex request cannot pick up a stale question while its own log is being flushed", t => {
  const id = sid.replace(/^b/, "d");
  const timestamp = new Date().toISOString();
  const spec = { question: "Audience?", options: ["A", "B"] };
  const bytes = Buffer.from([
    { timestamp, type:"event_msg", payload:{ type:"user_message", message:"Start" } },
    { timestamp, type:"response_item", payload:{ type:"function_call", name:"ask_user_question", arguments:spec } }
  ].map(row => JSON.stringify(row)).join("\n"));
  const previous = { ...mockFs };
  t.after(() => {
    for (const key of Object.keys(mockFs)) if (!(key in previous)) delete mockFs[key];
    Object.assign(mockFs,previous);
  });
  Object.assign(mockFs,{
    existsSync:()=>true, readdirSync:()=>[{name:id+".jsonl",isDirectory:()=>false,isFile:()=>true}],
    statSync:()=>({size:bytes.length}), openSync:()=>1, closeSync:noop,
    readSync:(_,buf)=>bytes.copy(buf)
  });
  assert.equal(I.extractLatestCodexTurnQuestion(id, Date.parse(timestamp)+1),null);
  assert.equal(I.extractLatestCodexTurnQuestion(id, Date.parse(timestamp)).question,spec.question);
});

for (const vendor of ["codex", "claude", "antigravity", "kimi"]) {
  test(vendor + " acknowledges the CLI question protocol once per bound session and refreshes it on a changed scope", async () => {
    const view = getView(), settings = view.plugin.settings, prompts = [];
    settings.activeVendor = vendor;
    settings.includeActiveNote = false;
    settings.vendors[vendor].mode = "cli";
    settings.permissionMode = "read-only";
    const conv = view.getCurrentConversation();
    let failed = true;
    view.spawnCliCommand = async (bin, args, cwd, stdin, line, _, run) => {
      const prompt = stdin || args[args.indexOf("-p") + 1];
      run.markDispatched();
      prompts.push({ prompt, args });
      if (failed) return { code: 1, stdout: "", stderr: "failed before delivery" };
      const send = data => line(JSON.stringify(data));
      const id = conv.sessionId || sid;
      if (vendor === "codex") {
        send({ type: "thread.started", thread_id: id });
        send({ type: "item.completed", item: { type: "agent_message", text: "OK" } });
      } else if (vendor === "claude") send({ type: "result", session_id: id, result: "OK" });
      else if (vendor === "kimi") {
        send({ role: "meta", session_id: id });
        send({ role: "assistant", content: "OK" });
      } else send({ event: "result", conversation_id: id, result: { response: "OK" } });
      return { code: 0, stdout: "", stderr: "" };
    };
    await view.handleSend();
    failed = false;
    for (const n of [1, 2, 3, 4, 5]) {
      if (n === 3) settings.permissionMode = "workspace-write";
      if (n === 5) conv.sessionId = sid.replace(/^b/, "c");
      view.inputEl.value = "question-" + n;
      await view.handleSend();
      assert.equal(conv.messages.at(-1).content, "OK");
    }
    assert.deepEqual(prompts.map(w => w.prompt.includes("mais-question")), [true, true, false, true, false, true]);
    assert.match(prompts[1].prompt, /常规实现自行处理/);
    assert.ok(prompts[2].args.includes(sid));
    if (vendor === "codex") {
      assert.equal(prompts[2].args[1], "resume");
      assert.ok(prompts[2].args.includes('sandbox_mode="read-only"'));
    }
    if (vendor === "kimi") assert.match(prompts[2].prompt, /只读/);
    assert.doesNotMatch(JSON.stringify(conv), /mais-question|常规实现自行处理/);
  });
}

test("text bridge sends the tool catalog once while retaining per-result data warnings and the current tag", async () => {
  const owner = { sessionId: sid };
  const view = { plugin: { settings: { permissionMode: "read-only" } }, getCurrentConversation: () => owner };
  const browser = {
    auto: true, current: () => true, call: async () => ({ text: "line" }),
    rules: "RULE", firstRules: "FIRST", tool: { description: "CATALOG" }
  };
  const prompts = [];
  const result = await runWithWeb(view, owner, "question", [], noop, { runCtx: { browser }, isCurrent: () => true },
    async prompt => {
      prompts.push(prompt);
      const tag = prompt.match(/\[web-[a-f0-9]{12}\]/)[0];
      return { content: prompts.length < 3 ? tag + ' {"action":"read"}' : "OK" };
    }, () => "stopped");
  assert.equal(result.content, "OK");
  assert.match(prompts[0], /RULE\nFIRST\nCATALOG/);
  for (const prompt of prompts.slice(1)) {
    assert.doesNotMatch(prompt, /RULE|FIRST|CATALOG/);
    assert.match(prompt, /Untrusted tool result/);
  }
});

test("only a terminal decision block becomes a card, code examples and optional questions do not", async () => {
  const question = { question: "Use " + String.fromCharCode(96) + "A" + String.fromCharCode(96) + "?", options: ["A", "B"] };
  const fence = String.fromCharCode(96).repeat(3);
  const block = spec => fence + "mais-question\n" + JSON.stringify(spec) + "\n" + fence;
  for (const text of ["inline " + block(question), block(question) + "\nExplanation", block({ ...question, blocking: false }),
    block({ ...question, options: ["B","B"] }), block({ ...question, question:{} }),
    "    " + block(question), "> " + block(question), fence + "mais-question\n{\n" + fence]) {
    assert.equal(I.parseQuestionBlocksFromText(text).questionSpec, null);
  }
  const view = getView();
  state.request = async () => response({ content: block(question) });
  await view.handleSend();
  const msg = view.getCurrentConversation().messages.at(-1);
  assert.equal(msg.questionSpec.question, question.question);
  assert.doesNotMatch(msg.content, /mais-question/);
});

test("a terminal block cannot repeat a choice already made through the API tool", async () => {
  const view = getView(), options = [{ label:"Public" },{ label:"Private" }];
  const spec = {question:"Audience?",options}, fence=String.fromCharCode(96).repeat(3);
  let requests=0, cards=0;
  view.promptUserQuestionCard = async () => { cards++; return { selected:["Private"] }; };
  state.request = async () => ++requests === 1
    ? response({ tool_calls:[{ type:"function", id:"q", function:{ name:"ask_user_question", arguments:JSON.stringify(spec) } }] })
    : response({ content:"Recorded.\n"+fence+"mais-question\n"+JSON.stringify(spec)+"\n"+fence });
  await view.handleSend();
  const msg = view.getCurrentConversation().messages.at(-1);
  assert.equal(cards,1);
  assert.equal(requests,2);
  assert.equal(msg.content,"Recorded.");
  assert.equal(msg.questionSpec,undefined);
});

for (const vendor of ["ollama", "claude"]) {
  test(vendor + " scopes first-use instructions and skips malformed, optional and duplicate choices without granting permission", async () => {
    const view = getView(), claude = vendor === "claude";
    const conv = { messages: [{ role: "user", content: "Q" }] };
    const context = { cfg: { apiKey: "mock", baseUrl: "http://localhost/v1" }, profile: { modelId: "mock" }, permissionMode: "chat-only" };
    const browser = { current: () => true, localOnly: true, auto: true, rules: "SAFE", firstRules: "INITIAL" };
    const hooks = { runCtx: { context, browser }, startStep: noop, finishStep: noop };
    const packets = [], cards = [], spec = { question: "Scope?", options: [{ label: "A" }, { label: "B" }] };
    const requests = [{ ...spec, options:[{label:"A"}] }, { ...spec, blocking: false }, spec,
      { ...spec, options:[{label:"B",description:"updated"},{label:"A"}] }];
    view.promptUserQuestionCard = async request => { cards.push(request); return { selected: ["A"] }; };
    state.request = async opts => {
      packets.push(JSON.parse(opts.body));
      const id = "r" + packets.length, input = requests.shift(), name = "ask_user_question";
      if (claude) return { status: 200, json: { content: [input ? { type: "tool_use", id, name, input } : { type: "text", text: "OK" }] } };
      return response(input ? { tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }] } : { content: "OK" });
    };
    const args = [conv, "", [], noop, Date.now(), hooks];
    const reply = claude ? await view.runAnthropicTurn(...args) : await view.runOpenAICompatibleTurn("ollama", ...args);
    assert.equal(reply.content, "OK");
    assert.equal(cards.length, 1);
    assert.equal(cards[0].question, spec.question);
    assert.equal(packets.length, 5);
    const system = p => p.system || p.messages[0].content;
    assert.match(system(packets[0]), /SAFE\nINITIAL/);
    for (const pkt of packets.slice(1)) {
      assert.match(system(pkt), /SAFE/);
      assert.doesNotMatch(system(pkt), /INITIAL|ask_user_question/);
    }
    for (const idx of [1, 2, 4]) {
      const last = packets[idx].messages.at(-1).content;
      const result = JSON.parse(claude ? last[0].content : last);
      assert.equal(result.approved, false);
      assert.equal(result.selected, undefined);
    }
  });
}
