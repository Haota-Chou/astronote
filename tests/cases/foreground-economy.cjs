"use strict";
const {test,assert,getView,state,simple}=require("../fixture.cjs");

for(const [mode,active,attached] of [["workspace-ask",true,true],["chat-only",true,false],["read-only",false,false],["read-only",true,true]]){
  test("same web question obeys explicit file scope "+mode+" / include "+active,async()=>{
    const view=getView(),packets=[];
    Object.assign(view.plugin.settings,{permissionMode:mode,includeActiveNote:active,autoBrowseWeb:true});
    view.inputEl.value="先搜索官网，为什么只有标题？";
    state.request=async req=>{packets.push(JSON.parse(req.body));return simple();};
    await view.handleSend();
    assert.equal(packets.length,1);
    const packet=packets[0], text=JSON.stringify(packet.messages);
    assert.equal((text.match(/FAKE NOTE/g)||[]).length,attached?1:0);
    const names=packet.tools.map(t=>t.function.name);
    assert.equal(names.includes("read_file"),mode!=="chat-only");
    assert.equal(names.includes("write_file"),mode==="workspace-ask");
    assert.ok(names.includes("obsidian_browser"));
    assert.ok(names.includes("ask_user_question"));
  });
}
