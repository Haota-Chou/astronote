"use strict";

const { assert, ctx, I, state, test } = require("../fixture.cjs");

function example() {
  const files = new Map(["Notes/Start.md", "Notes/实验 手册.md", "Manual.pdf", "Pic.png", "tool.exe",
    ".obsidian/Secret.md", "config/Hidden.md"].map(path => [path, { path, extension: path.split(".").pop() }]));
  const actions = [];
  const app = {
    vault: { configDir: "config", adapter: { basePath: "X:\\Test Vault" }, getAbstractFileByPath: p => files.get(p) },
    metadataCache: { getFileCache: () => ({ headings: [{ heading: "L10" }] }), getFirstLinkpathDest: (p, origin) => {
      if (p === "Hidden") return files.get("config/Hidden.md");
      if (p === "实验 手册" && origin === "Notes/Start.md") return files.get("Notes/实验 手册.md");
    } },
    workspace: { getLeaf: mode => ({ openFile: async (file, opts) => actions.push({ mode, file, opts }) }) }
  };
  const listeners = {};
  const body = { addEventListener: (type, fn) => { listeners[type] = fn; } };
  I.bindReplyLinks({ app, plugin: { manifest: { id: "multi-ai-sidebar" } } }, body, "Notes/Start.md");
  async function click(href, options = {}) {
    const link = { getAttribute: k => k === "href" || (k === "data-href" && !options.external) ? href : null };
    let prevented = false;
    await listeners[options.button === 1 ? "auxclick" : "click"]({
      type: options.button === 1 ? "auxclick" : "click", button: 0, ...options,
      target: { closest: () => link }, preventDefault() { prevented = true; }, stopPropagation() {}
    });
    return prevented;
  }
  return { app, files, actions, click, listeners };
}

test("reply links use the rendered note as origin and preserve headings, blocks and PDF pages", async () => {
  const { click, actions } = example();
  for (const [href, file, subpath] of [
    ["实验 手册#材料", "Notes/实验 手册.md", "#材料"],
    ["Notes/实验 手册#^part1", "Notes/实验 手册.md", "#^part1"],
    ["#Intro", "Notes/Start.md", "#Intro"],
    ["./实验 手册.md", "Notes/实验 手册.md", ""],
    ["../Manual.pdf#page=2", "Manual.pdf", "#page=2"]
  ]) {
    assert.equal(await click(href), true);
    assert.equal(actions.at(-1)?.file.path, file);
    assert.equal(actions.at(-1).opts.eState?.subpath || "", subpath);
    assert.equal(actions.at(-1).mode, false);
  }
  assert.equal(actions.length, 5);
});

test("absolute file links must resolve to existing files in this vault", async () => {
  const { click, actions } = example();
  for (const href of ["X:/Test%20Vault/Notes/实验%20手册.md", "file:///X:/Test%20Vault/Notes/实验%20手册.md",
    "X:%5CTest%20Vault%5CNotes%5C实验%20手册.md", "/X:/Test%20Vault/Notes/实验%20手册.md"]) {
    assert.equal(await click(href, { external: true }), true);
    assert.equal(actions.at(-1)?.file.path, "Notes/实验 手册.md");
  }
  assert.equal(actions.length, 4);
});

test("reply link handling leaves web navigation alone and honors new-tab gestures", async () => {
  const { click, actions } = example();
  assert.equal(await click("https://obsidian.md/help/links", { external: true }), false);
  assert.equal(await click("mailto:example@example.com", { external: true }), false);
  for (const option of [{ ctrlKey: true }, { metaKey: true }, { button: 1 }]) {
    await click("Manual.pdf", option);
    assert.equal(actions.at(-1)?.mode, "tab");
  }
  assert.equal(actions.length, 3);
});

test("missing, protected, outside, malformed or unsupported reply documents never open or create a file", async () => {
  const { click, actions, files } = example();
  const count = state.notices.length;
  const bad = ["Missing", "config/Hidden.md", "Hidden", ".obsidian/Secret.md", "../../Manual.pdf",
    "tool.exe", "Wrong/实验 手册.md", "file://other/Manual.pdf", "file:///X:/Test%20Vault2/Manual.pdf",
    "file:///X:/Test%20Vault/%xx", "X:/Elsewhere/Manual.pdf", "X:/Test%20Vault/../Manual.pdf",
    "Manual.pdf#page=0", "Manual.pdf#page=-1", "Manual.pdf#page=2\n", "//server/Manual.pdf"];
  for (const href of bad) assert.equal(await click(href, { external: /^(file:|X:)/.test(href) }), true, href);
  files.delete("Manual.pdf");
  await click("Manual.pdf");
  assert.equal(state.notices.length - count, bad.length + 1);
  assert.equal(actions.length, 0);
});

test("reply file locations use one-based line numbers and preserve an actual L-number heading", async () => {
  const { actions, click } = example();
  await click("Notes/Start.md:42");
  assert.equal(actions[0].opts.eState.line, 41);
  await click("Notes/Start.md#L42");
  assert.equal(actions[1].opts.eState.line, 41);
  await click("Notes/Start.md#L10");
  assert.equal(actions[2].opts.eState.subpath, "#L10");
});

test("host failures after resolution show a notice without retrying or leaking host details", async () => {
  const { app, click } = example();
  let attempts = 0;
  app.workspace.getLeaf = () => ({ async openFile() { attempts++; throw Error("private-host-path"); } });
  const count = state.notices.length;
  assert.equal(await click("Manual.pdf"), true);
  assert.equal(attempts, 1);
  assert.equal(state.notices.length, count + 1);
  assert.doesNotMatch(state.notices.at(-1), /private-host-path/);
});

test("only existing Markdown notes are sent to the native Page preview handler", () => {
  const { app, listeners, actions } = example();
  const events = [];
  app.workspace.trigger = (name, payload) => events.push([name, payload.source, payload.linktext]);
  for (const href of ["Notes/实验 手册#步骤", "Hidden", "Manual.pdf", "DoesNotExist", "../Outside.md"]) {
    const link = { contains: () => false, getAttribute: () => href };
    listeners.mouseover({ target: { closest: () => link } });
  }
  assert.deepEqual(events, [["hover-link", "multi-ai-sidebar", "Notes/实验 手册.md#步骤"]]);
  assert.equal(actions.length, 0);
});

test("a preview carries its own note path, leaves ordinary popovers alone and releases only its own handle", () => {
  const { app, listeners, actions } = example();
  const events = [];
  app.workspace.trigger = (name, payload) => events.push(payload);
  const hover = href => {
    const link = { contains: () => false, getAttribute: () => href };
    listeners.mouseover({ target: { closest: () => link } });
    return events.at(-1).hoverParent;
  };
  function popup() {
    const classes = new Set(["hover-popover"]);
    const children = [];
    const el = {
      classList: { add: c => classes.add(c), contains: c => classes.has(c) },
      querySelector: selector => selector === ":scope > .markdown-embed" ? {} : null,
      createDiv: ({ cls }) => {
        const name = { cls, createSpan: opts => { children.push(opts); return {}; } };
        return name;
      },
      prepend: () => {},
    };
    return { hoverEl: el, classes, children };
  }
  const one = hover("Notes/实验 手册#步骤");
  const first = popup(), otherWindow = popup();
  one.hoverPopover = first;
  assert(first.classes.has("mais-peek"));
  assert.deepEqual(first.children.map(c => c.text).filter(Boolean), ["Notes", "实验 手册"]);
  assert(!otherWindow.classes.has("mais-peek"));
  const two = hover("Notes/Start");
  const second = popup();
  assert.equal(two.hoverPopover, first);
  two.hoverPopover = second;
  one.hoverPopover = null;
  assert.equal(two.hoverPopover, second);
  assert.equal(second.children.at(-1).text, "Start");
  two.hoverPopover = null;
  assert.equal(two.hoverPopover, null);
  assert.equal(actions.length, 0);
});

test("third-party, missing or unfamiliar hover DOM falls back to the native view", () => {
  const { app, listeners } = example();
  app.workspace.trigger = (name, { hoverParent }) => {
    for (const popup of [{}, { hoverEl: { classList: { contains: () => false } } }]) {
      hoverParent.hoverPopover = popup;
      assert.equal(hoverParent.hoverPopover, popup);
      hoverParent.hoverPopover = null;
    }
  };
  const link = { contains: () => false, getAttribute: () => "Notes/Start" };
  listeners.mouseover({ target: { closest: () => link } });
});

test("only a user-quoted vault document can change the base for relative reply links", () => {
  const { app: { vault } } = example();
  const name = "Notes/实验 手册.md";
  const quote = { kind: "quote", sourcePath: name, source: { path: name } };
  const base = (items, active = "Notes/Start.md") => I.replyOrigin(vault, items, active);
  assert.equal(base([quote]), name);
  assert.equal(base([quote, quote]), name);
  assert.equal(base([quote, { kind: "file", name: "Example.md" }]), name);
  assert.equal(base([]), "Notes/Start.md");
  assert.equal(base(undefined, ""), "");
  assert.equal(base([{...quote, source: {path: name, external: "X:\\First"}}]), "Notes/Start.md");
  assert.equal(base([{...quote, source: null}]), "Notes/Start.md");
  assert.equal(base([{kind:"quote",source:{path:"config/Hidden.md"}}]), "Notes/Start.md");
  assert.equal(base([{kind:"quote",source:{path:"Manual.pdf",page:2}}]), "Notes/Start.md");
  assert.equal(base([{kind:"quote",source:{path:"Missing.md"}}]), "");
  const other = {kind:"quote",source:{path:"Notes/Start.md"}};
  assert.equal(base([quote,other],"Sibling.md"),"");
  assert.equal(base([quote,other],"Notes/Start.md"),"Notes/Start.md");
});

test("a saved quote can link to its exact note or PDF page but never promotes guessed paths", () => {
  const doc = att => I.quoteDocument({kind:"quote",...att}, "Config");
  const source = {path:"Notes/Start.md",excerpt:"Header",line:1};
  assert.equal(doc({source}),source);
  assert.equal(doc({sourcePath:source.path}),null);
  assert.equal(doc({source,sourcePath:"Other.md"}),null);
  assert.equal(doc({kind:"file",source}),null);
  assert.equal(doc({source:{...source,external:"X:\\First"}}),null);
  assert.equal(doc({source:{path:"Bare.pdf"}}),null);
  assert.equal(doc({source:{path:"Manual.pdf",page:4}}).page,4);
  for(const path of [".obsidian/a.md","Config/b.md","../Test.md","/share.md","file:////share","tool.exe"]){
    assert.equal(doc({source:{path}}),null,path);
  }
});

test("revealing an existing note activates the right leaf without stealing a newer selection", async () => {
  for (const moved of ["none","other","reused"]) {
    const { app, files } = example();
    const note = files.get("Notes/Start.md");
    const target = { view: {file: note} };
    const sidebar = {};
    app.workspace.activeLeaf = sidebar;
    app.workspace.getLeavesOfType = () => [target];
    app.workspace.revealLeaf = async leaf => {
      assert.equal(leaf, target);
      if (moved === "other") app.workspace.activeLeaf = {};
      if (moved === "reused") leaf.view.file = files.get("Notes/实验 手册.md");
    };
    let focused = 0;
    app.workspace.setActiveLeaf = (leaf, opts) => {
      assert.equal(leaf, target);
      assert.equal(opts.focus,true);
      focused++;
    };
    await I.revealSource({app},{path:note.path});
    assert.equal(focused,moved === "none" ? 1 : 0);
  }
});

function contextMenu(fixture, href, options = {}) {
  const link = {
    isConnected:true, href,
    ownerDocument:{getSelection:() => options.selected ? {isCollapsed:false,containsNode:n=>n===link} : null},
    getAttribute(k){return k==="href" || (k==="data-href" && !options.external) ? this.href : null;}
  };
  const event = {
    target:{closest:()=>link},preventDefault(){this.defaultPrevented=true;},stopPropagation(){}
  };
  fixture.listeners.contextmenu(event);
  return {link, menu:event.menu, prevented:event.defaultPrevented};
}

test("context actions preserve page and heading destinations and let Obsidian generate visible links", async t => {
  const fixture=example(), {app,actions,files}=fixture;
  const written=[];
  const prev=ctx.navigator;
  ctx.navigator={clipboard:{writeText:text=>written.push(text)}};
  t.after(()=>{ctx.navigator=prev;});
  const meta=[];
  app.fileManager={generateMarkdownLink:(file,destination,sub,alias="")=>{
    meta.push([file.path,destination,sub]);
    return file.extension==="md" ? "[[实验 手册"+sub+"]]" : "!["+alias+"]("+file.path+sub+")";
  }};
  app.workspace.getActiveFile=()=>files.get("Notes/Start.md");
  const pdf=files.get("Manual.pdf");
  pdf.name=pdf.path;
  const {menu,prevented}=contextMenu(fixture,"Manual.pdf#page=3");
  assert.ok(prevented);
  assert.equal(menu.items.length,3);
  assert.equal(actions.length,0);
  await menu.items[0].click();
  assert.equal(actions[0].mode,"tab");
  assert.equal(actions[0].opts.eState.subpath,"#page=3");
  await menu.items[1].click();
  assert.equal(actions[1].mode,"split");
  await menu.items[2].click();
  assert.deepEqual(written,["[Manual.pdf](Manual.pdf#page=3)"]);
  await contextMenu(fixture,"Notes/实验 手册.md#^a").menu.items[2].click();
  assert.equal(written.at(-1),"[[实验 手册#^a]]");
  assert.deepEqual(meta.at(-1),["Notes/实验 手册.md","Notes/Start.md","#^a"]);
});

test("a document menu leaves ordinary selections untouched and cannot act on a modified target", async () => {
  const fixture=example();
  const {actions,files}=fixture;
  for(const [path,options] of [["Manual.pdf",{selected:true}],["https://example.org",{external:true}],[".obsidian/Secret.md"],["file://server/file.md",{external:true}],["Missing.md"]]){
    const {menu,prevented}=contextMenu(fixture,path,options);
    assert.equal(menu,undefined);
    assert.ok(!prevented);
  }
  const detached=contextMenu(fixture,"Manual.pdf");
  detached.link.isConnected=false;
  await detached.menu.items[0].click();
  const replaced=contextMenu(fixture,"Manual.pdf");
  files.set("Manual.pdf",{path:"Manual.pdf",extension:"pdf"});
  await replaced.menu.items[0].click();
  const changed=contextMenu(fixture,"Manual.pdf");
  changed.link.href="Notes/Start.md";
  await changed.menu.items[1].click();
  assert.equal(actions.length,0);
});

test("relative links use the actual automatically attached note, never a later active editor or a tool result", () => {
  const {app:{vault}}=example();
  const auto={path:"Notes/实验 手册.md",attachedNote:true};
  const other="Notes/Start.md";
  assert.equal(I.replyOrigin(vault,[],other,[auto]),auto.path);
  assert.equal(I.replyOrigin(vault,null,other,[{path:auto.path}]),other);
  assert.equal(I.replyOrigin(vault,[],other,[{...auto,external:"X:\\Folder"}]),other);
  assert.equal(I.replyOrigin(vault,[],other,[{...auto,path:"Deleted.md"}]),"");
  assert.equal(I.replyOrigin(vault,[],other,[{...auto,path:"config/Hidden.md"}]),"");
  const explicit={kind:"quote",source:{path:other}};
  assert.equal(I.replyOrigin(vault,[explicit],"Elsewhere.md",[auto]),other);
  assert.equal(I.replyOrigin(vault,[{kind:"file",name:"Sample.txt"}],other,[auto]),auto.path);
});

function addDocument(files, path) {
  const name = path.split("/").pop();
  const file = { path, name, extension: name.split(".").pop() };
  files.set(path, file);
  return file;
}

test("a qualified link can name a subfolder of the cited note, never an unrelated suffix match", async () => {
  const fixture = example();
  const { files, app, actions, click, listeners } = fixture;
  const note = addDocument(files, "Notes/Data/校准 手册.md");
  const pdf = addDocument(files, "Notes/附件/周期.pdf");
  const canvas = addDocument(files, "Notes/Data/草图.canvas");
  const unrelated = addDocument(files, "Archive/Data/校准 手册.md");
  app.metadataCache.getFirstLinkpathDest = () => unrelated;
  const previews = [];
  app.workspace.trigger = (_, { linktext }) => previews.push(linktext);
  const href = "Data/校准 手册#步骤";
  const link = { contains: () => false, getAttribute: () => href };
  listeners.mouseover({ target: { closest: () => link } });
  assert.deepEqual(previews, [note.path + "#步骤"]);
  assert.equal(await click(href), true);
  assert.equal(actions[0].file, note);
  assert.equal(actions[0].opts.eState.subpath, "#步骤");
  await contextMenu(fixture, "附件/周期.pdf#page=3").menu.items[0].click();
  assert.equal(actions[1].file, pdf);
  assert.equal(actions[1].opts.eState.subpath, "#page=3");
  await click("Data/草图.canvas");
  assert.equal(actions[2].file, canvas);
  files.delete(note.path);
  for (const missing of [href, "Unknown/校准 手册", "Wrong/../Data/草图.canvas", "Missing/周期.pdf"]) {
    assert.equal(await click(missing), true);
  }
  assert.equal(actions.length, 3);
  assert.equal(contextMenu(fixture, href).menu, undefined);
});

test("the vault's own link format distinguishes a root file from its identically named local file", async () => {
  for (const name of ["重复", "Data/重复", "Data/重复.md", "Data/重复.pdf"]) {
    const { files, app, actions, click } = example();
    const full = name.includes(".") ? name : name + ".md";
    const root = addDocument(files, full);
    const local = addDocument(files, "Notes/" + full);
    app.metadataCache.getFirstLinkpathDest = () => root;
    let relative = true;
    app.metadataCache.fileToLinktext = (file, from, omit) => {
      assert.equal(from, "Notes/Start.md");
      const dest = relative ? file === local ? full : "../" + full : file.path;
      return omit ? dest.replace(/\.md$/, "") : dest;
    };
    await click(name);
    await click("../" + name);
    relative = false;
    await click(name);
    await click("./" + name);
    assert.deepEqual(actions.map(a => a.file.path), [local.path, root.path, root.path, local.path], name);
    delete app.metadataCache.fileToLinktext;
    await click(name);
    assert.equal(actions.at(-1).file, root);
  }
});

test("a rerouted relative link with a literal percent sign is decoded once and only inside the vault", async () => {
  const { files, actions, click } = example();
  const local = addDocument(files, "Notes/Data/50% + 20.md");
  const parent = addDocument(files, "Other/复查 (+10%).pdf");
  const literal = addDocument(files, "Notes/Data/值%20空格.md");
  const space = addDocument(files, "Notes/Data/值 空格.md");
  const ext = { external: true };
  assert.equal(await click("Data/50%25%20+%2020.md#%E6%AD%A5%E9%AA%A4", ext), true);
  assert.equal(actions[0].opts.eState.subpath, "#步骤");
  await click(encodeURI("../" + parent.path + "#page=2"), ext);
  assert.equal(actions[1].opts.eState.subpath, "#page=2");
  await click("Data/值%20空格.md");
  await click("Data/值 空格.md");
  await click("Data/值%2520空格.md", ext);
  assert.deepEqual(actions.map(x => x.file), [local, parent, literal, space, literal]);
  for (const url of ["https://site.org/50%25.md", "mailto:user%25.md", "obsidian://open?file=x%25.md",
    "data:text/plain,50%25.md", "foo:50%25.md", "Data/50%25.zip", "Data/manual.md?url=50%25.md",
    "Data/50%20+%2020.md", "downloads/file.pdf"]) {
    assert.equal(await click(url, ext), false, url);
  }
  addDocument(files, "config/private%.md");
  addDocument(files, ".obsidian/private%.md");
  for (const url of ["../config/private%25.md", ".obsidian/private%25.md", "../../Other/复查%20(+10%25).pdf",
    "%2F%2Fserver/private%25.md", "Missing/50%25.md", "Data/50%25%xx.md", "Data%3A50%25.md",
    "Data/50%25%20+%2020.md#%00", "Other/复查%20(+10%25).pdf#page=0"]) {
    await click(url, ext);
  }
  assert.equal(actions.length, 5);
});

test("an explicit relative path stays anchored to its citation with no fallback to root on deletion", async () => {
  const { files, actions, app, click } = example();
  const root = addDocument(files, "Data/记录.md");
  const child = addDocument(files, "Notes/Data/记录.md");
  const config = addDocument(files, "Notes/config/记录.md");
  app.metadataCache.getFirstLinkpathDest = () => root;
  await click("./Data/记录");
  assert.equal(actions[0].file, child);
  files.delete(child.path);
  for (const name of ["./Data/记录", "config/记录", "../Notes/config/记录", config.path, "../../Data/记录"]) {
    await click(name);
  }
  assert.equal(actions.length, 1);
  await click("Data/记录");
  assert.equal(actions.at(-1).file, root);
});

test("copy preserves Markdown escapes in paths and headings without re-encoding visible labels or wiki links", async t => {
  const fixture = example();
  const { app, files } = fixture;
  const saved = ctx.navigator, clipboard = [];
  ctx.navigator = { clipboard: { writeText: text => clipboard.push(text) } };
  t.after(() => { ctx.navigator = saved; });
  const note = addDocument(files, "Notes/A/50% 与 %20.md");
  const pdf = addDocument(files, "Notes/A/附录 20% (上.pdf");
  let wiki = false;
  app.workspace.getActiveFile = () => files.get("Notes/Start.md");
  app.metadataCache.fileToLinktext = (f, from, omit) => {
    assert.equal(from, "Notes/Start.md");
    return f.path.slice(6).replace(/\.md$/, omit ? "" : ".md");
  };
  app.metadataCache.getFirstLinkpathDest = path => path.includes("附录") ? pdf : note;
  app.fileManager = { generateMarkdownLink: (f, from, sub) => {
    const name = app.metadataCache.fileToLinktext(f, from, wiki) + sub;
    if (wiki) return "[[" + name + "]]";
    return (f === note ? "[50% 与 %20]" : "![]") + "(" + name.replace(/ /g, "%20") + ")";
  } };
  const copy = href => contextMenu(fixture, href).menu.items[2].click();
  await copy(note.path + "#进度 10%");
  await copy(pdf.path + "#page=3");
  wiki = true;
  await copy(note.path + "#进度 10%");
  assert.deepEqual(clipboard, [
    "[50% 与 %20](A/50%25%20与%20%2520.md#进度%2010%25)",
    "[附录 20% (上.pdf](A/附录%2020%25%20%28上.pdf#page=3)",
    "[[A/50% 与 %20#进度 10%]]"
  ]);
});

test("copy only adds an explicit local prefix if an unqualified generated link would open the wrong document", async t => {
  const fixture = example();
  const { app, files } = fixture;
  const saved = ctx.navigator, clipboard = [];
  ctx.navigator = { clipboard: { writeText: text => clipboard.push(text) } };
  t.after(() => { ctx.navigator = saved; });
  const local = addDocument(files, "Notes/Data/同名.md");
  const root = addDocument(files, "Data/同名.md");
  app.workspace.getActiveFile = () => files.get("Notes/Start.md");
  let wiki = false, collision = true;
  app.metadataCache.getFirstLinkpathDest = name => collision && !name.startsWith("./") ? root : local;
  app.metadataCache.fileToLinktext = (file, from, omit) => omit ? "Data/同名" : "Data/同名.md";
  app.fileManager = { generateMarkdownLink: () => wiki ? "[[Data/同名#^step]]" : "[同名](Data/同名.md#^step)" };
  const copy = () => contextMenu(fixture, "./Data/同名#^step").menu.items[2].click();
  await copy();
  wiki = true;
  await copy();
  collision = false;
  await copy();
  assert.deepEqual(clipboard, ["[同名](./Data/同名.md#^step)", "[[./Data/同名#^step]]", "[[Data/同名#^step]]"]);
});
