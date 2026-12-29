"use strict";
const {test,assert,getView,state,simple}=require("../fixture.cjs");
const {autoTool,validAutoAction}=require("../../src/core/web-intent.js");
const {browserTicket}=require("../../src/application/web-link.js");
const {omissions,takeOmissions}=require("../../src/application/turn-options.js");

for(const prompt of ["打开 B站","打开 https://new.site.test/lesson?query=1","核实发布时间","打开官网，等确认","Search for a paper\nexample"]){
  test("authorized discovery exposes options without prefetch for "+prompt,async()=>{
    const view=getView();
    view.plugin.settings.autoBrowseWeb=true;
    let touched=0;
    const doc={},guest=Object.assign(new EventTarget(),{
      isConnected:true,getURL:()=>"https://docs.test/one",getClientRects:()=>[{}],
      executeJavaScript:()=>{touched++;throw new Error("no implicit read");}
    });
    const containerEl={ownerDocument:doc,isConnected:true,getClientRects:()=>[{}],querySelector:()=>guest};
    const leaf={view:{getViewType:()=>"webviewer",containerEl}};
    view.rootEl={ownerDocument:doc};
    view.app.workspace.getMostRecentLeaf=()=>leaf;
    view.app.workspace.getLeaf=()=>{touched++;throw new Error("no implicit navigation");};
    view.inputEl.value=prompt;
    const packets=[];
    state.request=async opts=>{packets.push(JSON.parse(opts.body));return simple();};
    await view.handleSend();
    assert.equal(touched,0);
    assert.equal(packets.length,1);
    const tool=packets[0].tools.find(t=>t.function.name===autoTool.name);
    assert.deepEqual(tool.function.parameters,autoTool.inputSchema);
    for (const arg of [{action:"search",query:"another destination"},{action:"visit",url:"https://unknown.test/v(2)?query=x"},
      {action:"open",ref:"w1-1"},{action:"title"},{action:"selection"}])assert.ok(validAutoAction(arg,prompt),arg.action);
  });
}
test("only explicit draft exclusions opt out of discovery and disappear at send",()=>{
  const view=getView(),conv=view.getCurrentConversation();
  Object.assign(view.plugin.settings,{autoBrowseWeb:true,enhancedActions:true});
  for(const key of ["web","*"]){
    const ticket=browserTicket(view,"只用本地资料");
    assert.equal(ticket.scope().localOnly,false);
    omissions(conv).add(key);
    const disabled=browserTicket(view,"请访问该网站");
    if(key==="*")assert.equal(disabled,undefined);
    else assert.equal(disabled.scope().localOnly,true);
    assert.deepEqual(takeOmissions(conv),[key]);
    assert.equal(browserTicket(view).scope().localOnly,false);
  }
});
