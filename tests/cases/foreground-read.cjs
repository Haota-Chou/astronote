"use strict";
const {test,assert,state,getView,simple} = require("../fixture.cjs");

const queries=[
  "查看当前网页，只读标题。","请阅读网页选区","阅读网页，等我确认再读","请列出控件，只检查不要修改。",
  "为什么访问不了这个网页？","打开官网","搜索一下","例子：打开网页",
  "“只看控件”是什么意思？","第一步看网页\n第二步解释原因","Open this site https://docs.example.org/(main)?query=one",
  "这次不带历史，举例说明这个开关","Read the title and explain the selection.","\x60\x60\x60md\n打开官网\n\x60\x60\x60"
];
for(const query of queries) test("UI grants survive the exact user message "+JSON.stringify(query),async()=>{
  const view=getView(), packets=[];
  Object.assign(view.plugin.settings,{autoBrowseWeb:true,enhancedActions:true,windowActions:true,activeWorkspace:view.getVaultBasePath()});
  const file={path:"Project.md",extension:"md"};
  const leaf={view:{file,getViewType:()=>"markdown"}};
  Object.assign(view.app.workspace,{getActiveFile:()=>file,getMostRecentLeaf:()=>leaf});
  view.inputEl.value=query;
  state.request=async opts=>{packets.push(JSON.parse(opts.body));return simple();};
  await view.handleSend();
  assert.equal(packets.length,1,view.getCurrentConversation().messages.at(-1)?.content);
  const packet=packets[0], body=JSON.stringify(packet.messages);
  assert.ok(packet.messages.some(m=>m.role==="user"&&m.content.includes(query)));
  assert.match(body,/FAKE NOTE Project.md/);
  const tools=new Map(packet.tools.map(t=>[t.function.name,t.function.parameters]));
  for (const name of ["obsidian_browser","obsidian_vault","obsidian_computer","ask_user_question","read_file","write_file"])assert.ok(tools.has(name),name);
  const actions=tools.get("obsidian_browser").properties.action.enum;
  for(const name of ["read","title","selection","visit","search","find","inspect","submit","capture"])assert.ok(actions.includes(name),name);
});
