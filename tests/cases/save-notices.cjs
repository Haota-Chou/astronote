"use strict";
const { test, assert, getView, state, simple } = require("../fixture.cjs");

function lockedView() {
  const v = getView(), p = v.plugin, c = v.getCurrentConversation();
  const log = { locked: true, writes: 0, calls: 0 };
  p.beforeWrite = async () => {
    log.writes++;
    if (log.locked) throw Error("fixture-private-path");
  };
  state.request = async () => { log.calls++; return simple(); };
  const answer = async () => {
    const msg = c.messages.at(-1);
    msg.questionAnswered = true;
    msg.questionAnswerSummary = "my choice";
    await v.executeTurnPayload({convId:c.id, vendorId:"ollama", rawPrompt:"my choice", answerTo:msg});
    await p._saveTail;
  };
  c.messages.push({role:"assistant",content:"choose",questionSpec:{question:"pick",options:["A","B"]}});
  return {v,p,c,log,answer};
}

test("a rejected answer and its failed rollback report one warning with two writes", async () => {
  state.notices.length = 0;
  const {p,c,log,answer} = lockedView();
  await answer();
  assert.equal(log.writes,2);
  assert.equal(log.calls,0);
  assert.equal(c.messages.length,1);
  assert.equal(c.messages[0].questionAnswered,false);
  assert.equal(p._saveUnverified,true);
  assert.equal(state.notices.length,1);
  assert.match(state.notices[0],/会话保存失败/);
  assert.doesNotMatch(state.notices[0],/fixture-private-path/);
});

test("repeated answer failures share one warning until verified recovery", async () => {
  state.notices.length = 0;
  const {p,log,answer} = lockedView();
  await answer();
  await answer();
  assert.equal(state.notices.length,1);
  assert.equal(log.writes,4);
  log.locked = false;
  await p.saveSettings();
  assert.equal(p._saveUnverified,false);
  log.locked = true;
  await answer();
  assert.equal(state.notices.length,2);
  assert.equal(log.calls,0);
});

test("one plugin cannot suppress another plugin's storage warning", async () => {
  state.notices.length = 0;
  const a=lockedView(), b=lockedView();
  await Promise.all([a.answer(),b.answer()]);
  assert.equal(state.notices.length,2);
  assert.equal(a.p._saveUnverified,true);
  assert.equal(b.p._saveUnverified,true);
});

test("unsent draft notices coalesce without masking an earlier answer failure", async () => {
  state.notices.length = 0;
  const {p,v,c,log,answer}=lockedView();
  await answer();
  await v.handleSend();
  await p._saveTail;
  await v.resumeQueueForConv(c.id);
  await p._saveTail;
  assert.equal(v.getQueueForConv(c.id).length,1);
  assert.equal(p._saveUnverified,true);
  assert.equal(log.calls,0);
  assert.equal(state.notices.filter(t=>t.includes("消息未发送")).length,1);
  assert.equal(state.notices.filter(t=>t.includes("会话保存失败")).length,1);
});

test("a dismissed save warning can be shown again while the disk is still locked", async () => {
  state.notices.length = 0;
  const {v,p}=lockedView();
  await v.createNewConversation();
  assert.equal(state.notices.length,1);
  const active = p._saveNotice;
  active.noticeEl = {isConnected:false};
  await v.createNewConversation();
  assert.equal(state.notices.length,2);
  assert.equal(p._saveUnverified,true);
});

test("a slow corrective write cannot report the same failed answer a second time", async () => {
  state.notices.length=0;
  const {p,answer}=lockedView();
  const gate=Promise.withResolvers(), started=Promise.withResolvers();
  let n=0;
  p.beforeWrite=async()=>{
    if(++n===2){started.resolve();await gate.promise;}
    throw Error("write blocked");
  };
  const work=answer();
  await started.promise;
  assert.equal(state.notices.length,1);
  if(p._saveNotice) p._saveNotice.noticeEl = {isConnected:false};
  gate.resolve();
  await work;
  assert.equal(n,2);
  assert.equal(state.notices.length,1);
});

test("resuming a draft clears its warning and a later rejection warns again", async () => {
  state.notices.length=0;
  const {p,c,v,log}=lockedView();
  await v.handleSend();
  await p._saveTail;
  assert.equal(state.notices.length,1);
  log.locked=false;
  await v.resumeQueueForConv(c.id);
  assert.equal(log.calls,1);
  assert.equal(v.getQueueForConv(c.id).length,0);
  log.locked=true;
  v.inputEl.value="a different message";
  await v.handleSend();
  await p._saveTail;
  assert.equal(state.notices.length,2);
  assert.equal(log.calls,1);
});

test("a cancellation with a failed corrective write still warns once", async () => {
  state.notices.length=0;
  const {p,c,v,log}=lockedView();
  const started=Promise.withResolvers(), gate=Promise.withResolvers();
  p.beforeWrite=async()=>{
    if(++log.writes===1){ started.resolve(); await gate.promise; return; }
    throw Error("unwritable");
  };
  const turn=v.handleSend();
  await started.promise;
  await v.abortConvRun(c.id,{fromClose:true});
  gate.resolve();
  await turn;
  await p._saveTail;
  assert.equal(log.calls,0);
  assert.equal(log.writes,2);
  assert.equal(v.getQueueForConv(c.id).length,1);
  assert.equal(p._saveUnverified,true);
  assert.equal(state.notices.length,1);
});
