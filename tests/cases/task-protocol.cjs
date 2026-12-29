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
    assert.match(prompts[1].prompt, /主动使用提问工具/);
    assert.ok(prompts[2].args.includes(sid));
    if (vendor === "codex") {
      assert.equal(prompts[2].args[1], "resume");
      assert.ok(prompts[2].args.includes('sandbox_mode="read-only"'));
    }
    if (vendor === "kimi") assert.match(prompts[2].prompt, /只读/);
    assert.doesNotMatch(JSON.stringify(conv), /mais-question|主动使用提问工具/);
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

test("real question fences allow prose, preserve literal examples and retain optional questions", async () => {
  const question = { question: "Use " + String.fromCharCode(96) + "A" + String.fromCharCode(96) + "?", options: ["A", "B"] };
  const fence = String.fromCharCode(96).repeat(3);
  const block = spec => fence + "mais-question\n" + JSON.stringify(spec) + "\n" + fence;
  for (const text of ["inline " + block(question), fence+"\x60md\n"+block(question)+"\n"+fence+"\x60",
    block({ ...question, question:{} }),
    "    " + block(question), "> " + block(question), fence + "mais-question\n{\n" + fence]) {
    assert.equal(I.parseQuestionBlocksFromText(text).questionSpec, null);
  }
  const view = getView();
  const text = "Before\r\n"+block({...question,blocking:false})+"\nAfter";
  const parsed = I.parseQuestionBlocksFromText(text);
  assert.equal(parsed.questionSpec.question,question.question);
  assert.equal(parsed.cleanText,"Before\r\nAfter");
  const combined = I.parseQuestionBlocksFromText(block(question)+"\nKeep me\n"+block({question:"More?"}));
  assert.deepEqual(Array.from(combined.questionSpec.questions,s=>s.question),[question.question,"More?"]);
  assert.equal(combined.cleanText,"Keep me");
  state.request = async () => response({ content: text });
  await view.handleSend();
  const msg = view.getCurrentConversation().messages.at(-1);
  assert.equal(msg.questionSpec.question, question.question);
  assert.doesNotMatch(msg.content, /mais-question/);
});

test("the next question remains visible after an identical prior API request was answered", async () => {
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
  assert.equal(msg.questionSpec.question,spec.question);
  assert.ok(!msg.questionAnswered);
});

for (const vendor of ["ollama", "claude"]) {
  test(vendor + " delivers every valid question with the actual answer and never manufactures consent", async () => {
    const view = getView(), claude = vendor === "claude";
    const conv = { messages: [{ role: "user", content: "Q" }] };
    const context = { cfg: { apiKey: "mock", baseUrl: "http://localhost/v1" }, profile: { modelId: "mock" }, permissionMode: "chat-only" };
    const browser = { current: () => true, localOnly: true, auto: true, rules: "SAFE", firstRules: "INITIAL" };
    const hooks = { runCtx: { context, browser }, startStep: noop, finishStep: noop };
    const packets = [], cards = [], spec = { question: "Scope?", options: [{ label: "A" }, { label: "B" }] };
    const requests = [{ ...spec, options:[{label:"A"}] }, { ...spec, blocking: false }, spec,
      { ...spec, options:[{label:"B",description:"updated"},{label:"A"}] }];
    const long = Array.from({length:12}, (_,i)=>({label:"choice-"+i}));
  requests.push({question:"Many?",multi_select:true,options:long},{question:"Free?"},{question:""});
  const realAnswers = [
    {selected:["A"]},{skipped:true,selected:[],note:""},{selected:["B"]},{selected:["A"]},
    {selected:["choice-0","choice-11"],note:"actual"},{selected:[],note:"free text"}
  ];
  view.promptUserQuestionCard = async request => { cards.push(request); return realAnswers[cards.length-1]; };
    state.request = async opts => {
      packets.push(JSON.parse(opts.body));
      const id = "r" + packets.length, input = requests.shift(), name = "ask_user_question";
      if (claude) return { status: 200, json: { content: [input ? { type: "tool_use", id, name, input } : { type: "text", text: "OK" }] } };
      return response(input ? { tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }] } : { content: "OK" });
    };
    const args = [conv, "", [], noop, Date.now(), hooks];
    const reply = claude ? await view.runAnthropicTurn(...args) : await view.runOpenAICompatibleTurn("ollama", ...args);
    assert.equal(reply.content, "OK");
    assert.equal(cards.length, 6);
  assert.equal(cards[0].options.length,1);
  assert.equal(cards[4].options.length,12);assert.equal(cards[4].multi_select,true);
  assert.equal(cards[5].options.length,0);
    assert.equal(cards[0].question, spec.question);
    assert.equal(packets.length, 8);
    const system = p => p.system || p.messages[0].content;
    assert.match(system(packets[0]), /SAFE\nINITIAL/);
    for (const pkt of packets.slice(1)) {
      assert.match(system(pkt), /SAFE/);
      assert.doesNotMatch(system(pkt), /INITIAL|ask_user_question/);
    }
    for (let idx=1;idx<packets.length;idx++) {
      const last = packets[idx].messages.at(-1).content;
      const result = JSON.parse(claude ? last[0].content : last);
      if(idx===7) assert.equal(result.error,"invalid_question");
    else assert.deepEqual(result,realAnswers[idx-1]);
    assert.equal(result.approved,undefined);
    }
  });
}
