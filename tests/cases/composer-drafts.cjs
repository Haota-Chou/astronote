"use strict";

const {test, assert, getView, noop, state, simple} = require("../fixture.cjs");

function room() {
  const v = getView();
  const first = v.getCurrentConversation();
  const second = {id:"other",title:"Another conversation",messages:[]};
  v.plugin.settings.conversationsByVendor.ollama.push(second);
  v.plugin.settings.includeActiveNote = false;
  v.plugin.settings.permissionMode = "chat-only";
  v.inputEl = {
    value: "Draft A  ", selectionStart: 1, selectionEnd: 6, selectionDirection: "backward", scrollTop: 6,
    setSelectionRange(start,end,direction) {
      this.selectionStart = start;
      this.selectionEnd = end;
      this.selectionDirection = direction;
    },
    focus: noop
  };
  v.syncActiveConversationFromDisk = async () => {};
  return { v, first, second, open: conv => v.selectConversation("local:" + conv.id) };
}

test("switching chats isolates unsent text, selection, quoted notes and starter state without writing them", async () => {
  const { v, first, second, open } = room();
  v.addQuoteAttachment({text:"private citation",sourcePath:"P.md",source:{path:"P.md"},vaultNote:true});
  v._starterDraft = {conv:first,value:v.inputEl.value,base:"D"};
  await open(second);
  assert.equal(v.inputEl.value,"");
  assert.equal(v.pendingAttachments.length,0);
  assert.equal(v._starterDraft,null);
  v.inputEl.value="Private B";
  await open(first);
  assert.equal(v.inputEl.value,"Draft A  ");
  assert.deepEqual([v.inputEl.selectionStart,v.inputEl.selectionEnd,v.inputEl.selectionDirection,v.inputEl.scrollTop],[1,6,"backward",6]);
  assert.equal(v.pendingAttachments[0].text,"private citation");
  assert.equal(v._starterDraft.conv, first);
  await v.createNewConversation();
  assert.equal(v.pendingAttachments.length,0);
  assert.equal(v.inputEl.value,"");
  await open(second);
  assert.equal(v.inputEl.value,"Private B");
  assert.doesNotMatch(JSON.stringify(await v.plugin.loadData()),/Draft A|private citation|Private B/);
});

test("the draft changes before storage awaits, including a failed save, and remains separate from queues", async () => {
  const {v,first,second,open} = room();
  let release;
  v.plugin.beforeWrite = () => new Promise(resolve=>{release=resolve;});
  const selecting = open(second);
  const observed = v.inputEl.value;
  v.inputEl.value="Send second";
  v.enqueueCurrentDraft();
  await new Promise(resolve=>setImmediate(resolve));
  release();
  await selecting;
  assert.equal(observed,"");
  v.plugin.beforeWrite = async () => { throw Error("storage"); };
  await open(first);
  assert.equal(v.inputEl.value,"Draft A  ");
  assert.equal(v.getQueueForConv(second.id)[0].rawPrompt,"Send second");
  assert.equal(v.getQueueForConv(first.id).length,0);
  await open(second);
  assert.equal(v.inputEl.value,"");
});

test("late file and image reads finish in the originating chat and cannot focus the new one", async () => {
  const {v,first,second,open}=room();
  let complete;
  v.inputEl.value="";
  v.inputEl.focus=()=>assert.fail("focus moved");
  v.readFileAsText=()=>new Promise(resolve=>{complete=resolve;});
  v.readFileAsDataUrl=async()=>"data:image/png;base64,MTIz";
  const pending=v.addAttachmentFiles([{name:"A.txt",size:20},{name:"A.png",type:"image/png",size:6}]);
  await open(second);
  complete("late private content");
  await pending;
  assert.equal(v.pendingAttachments.length,0);
  await open(first);
  assert.deepEqual(Array.from(v.pendingAttachments,a=>a.name),["A.txt","A.png"]);
  assert.equal(v.pendingAttachments[0].textContent,"late private content");
  assert.doesNotMatch(JSON.stringify(v.plugin.settings),/late private content|MTIz/);
});

test("deletion and close cancel outstanding reads without restoring their data to a reused ID", async () => {
  for (const action of ["delete","close"]) {
    const {v,first,second,open}=room();
    let complete;
    v.readFileAsText=()=>new Promise(resolve=>{complete=resolve;});
    const task=v.addAttachmentFiles([{name:"forgotten.txt",size:2}]);
    await open(second);
    if (action==="delete") {
      await v.deleteConversationById(first.id);
      v.plugin.settings.conversationsByVendor.ollama.push({id:first.id,title:"Replacement",messages:[]});
    } else v._closed=true;
    complete("never restore");
    await task;
    assert.equal(v.pendingAttachments.length,0);
    if(action==="delete"){
      await open(first);
      assert.equal(v.inputEl.value,"");
      assert.equal(v.pendingAttachments.length,0);
    }
  }
});

test("enter, queue and interrupt cannot send a half-loaded attachment batch", async () => {
  const {v}=room();
  let complete;
  v.executeTurnPayload=()=>assert.fail("premature send");
  v.interruptAndRunPayload=()=>assert.fail("premature interruption");
  v.readFileAsText=()=>new Promise(resolve=>{complete=resolve;});
  const task=v.addAttachmentFiles([{name:"wait.txt",size:10}]);
  await v.handleSend();
  await v.steerCurrentDraft();
  assert.equal(v.enqueueCurrentDraft(),false);
  assert.equal(v.getActiveQueue().length,0);
  assert.equal(v.inputEl.value,"Draft A  ");
  complete("ready");
  await task;
  assert.equal(v.enqueueCurrentDraft(),true);
  assert.equal(v.getActiveQueue()[0].attachments[0].textContent,"ready");
});

test("asking directly from the editor leaves the sidebar draft untouched, both idle and busy", async () => {
  for (const busy of [false,true]) {
    const {v,first}=room();
    const requests=[];
    state.request=async({body})=>{requests.push(body);return simple();};
    v.addQuoteAttachment({text:"DO-NOT-SEND",sourcePath:"NotSelected.md"});
    if(busy)v.isConvBusy=()=>true;
    await v.askWithQuote({prompt:"A separate question",text:"CHOSEN",source:{path:"Chosen.md"},sourcePath:"Chosen.md"});
    assert.equal(v.inputEl.value,"Draft A  ");
    assert.equal(v.pendingAttachments.length,1);
    assert.equal(v.pendingAttachments[0].text,"DO-NOT-SEND");
    const item=busy?v.getQueueForConv(first.id)[0]:first.messages[0];
    assert.equal(item.attachments.length,1);
    assert.equal(item.attachments[0].text,"CHOSEN");
    assert.equal(requests.length,busy?0:1);
    if(!busy){
      assert.match(requests[0],/CHOSEN/);
      assert.doesNotMatch(requests[0],/DO-NOT-SEND|Draft A/);
    }
  }
});

test("closing a sidebar clears transient text and files, including detached editors and older drafts", async () => {
  const {v,first,second,open}=room();
  v.contentEl={empty:noop};
  v.cancelProgressiveReveal=noop;
  v.setBusy=noop;
  await open(second);
  v.inputEl.value="Another unfinished draft";
  v.addQuoteAttachment({text:"never save this",sourcePath:"Temp.md"});
  await v.onClose();
  assert.equal(v._composerOwner,null);
  assert.equal(v._composerDrafts,null);
  assert.equal(v.pendingAttachments.length,0);
  assert.equal(v.inputEl.value,"");
  v._closed=false;
  await open(first);
  assert.equal(v.inputEl.value,"");
  assert.equal(v.pendingAttachments.length,0);
});

test("late file reads do not pull focus out of an editor or leave out the second batch", async () => {
  const {v}=room();
  const editor={};
  const doc={activeElement:v.inputEl};
  v.inputEl.ownerDocument=doc;
  v.inputEl.focus=()=>assert.fail("focus moved");
  const finish={};
  v.readFileAsText=file=>new Promise(resolve=>{finish[file.name]=resolve;});
  const first=v.addAttachmentFiles([{name:"1.txt",size:2}]);
  const second=v.addAttachmentFiles([{name:"2.txt",size:1}]);
  doc.activeElement=editor;
  finish["2.txt"]("B");
  await second;
  assert.equal(v.enqueueCurrentDraft(),false);
  finish["1.txt"]("A");
  await first;
  assert.equal(v.enqueueCurrentDraft(),true);
  assert.deepEqual(Array.from(v.getActiveQueue()[0].attachments,a=>a.textContent).sort(),["A","B"]);
  assert.equal(doc.activeElement,editor);
});
