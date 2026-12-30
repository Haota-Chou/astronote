"use strict";
const { assert, noop, testIcons, mockObs, I, getView, test } = require("../fixture.cjs");
const { localizedPlugin, languageSamples } = require("../locales.cjs");

test("settings cover all providers using the same searchable rows and legacy fallback", () => {
  const { plugin, local } = localizedPlugin("en");
  plugin.settings = I.mergeSettings({});
  const tab = new local.MultiAISettingTab({}, plugin);
  const groups = tab.getSettingDefinitions();
  assert.equal(groups.length, 13);
  const all = groups.flatMap(g => g.items);
  assert.equal(all.length,46);
  assert.equal(groups[0].items[5].name,"Audio and video");
  assert.equal(groups[0].items[4].name,"Course and source tracking");
  assert.equal(plugin.settings.studyMode,false);
  assert.equal(groups[0].items[3].name,"Obsidian window");
  assert.equal(plugin.settings.windowActions,false);
  const controls = all.filter(c => !["Obsidian window","Course and source tracking","Audio and video"].includes(c.name));
  const existing = controls.filter(c => c.name !== "Web and vault actions");
  assert.equal(existing.filter(c => c.name !== "Automatic web browsing").length, 41);
  assert.equal(existing.length, 42);
  assert.equal(controls.length, 43);
  assert.equal(groups[0].items[2].name, "Web and vault actions");
  assert.equal(groups[0].items[1].name, "Automatic web browsing");
  assert(groups.every(g => g.heading && g.items.every(i => i.name && typeof i.render === "function")));
});

test("sponsorship stays hidden without a valid, publisher-supplied HTTPS link", () => {
  const { plugin, local } = localizedPlugin("en");
  plugin.settings = local.mergeSettings({});
  plugin.settings.fundingUrl = "https://example.org/ignored";
  const tab = new local.MultiAISettingTab({}, plugin);
  for (const fundingUrl of [undefined, null, "", {}, "not a URL", "javascript:void(0)",
    "http://example.org/unsafe", "https://name:password@example.org"]) {
    plugin.manifest = { fundingUrl };
    assert.equal(tab.getSettingDefinitions().length, 13);
  }
});

test("one optional sponsor link renders in every language without changing the vault settings", () => {
  const fundingUrl = "https://example.org/support";
  for (const code of Object.keys(languageSamples)) {
    const { plugin, local } = localizedPlugin(code);
    plugin.manifest = { fundingUrl };
    plugin.settings = local.mergeSettings({});
    const before = JSON.stringify(plugin.settings);
    const tab = new local.MultiAISettingTab({}, plugin);
    const groups = tab.getSettingDefinitions();
    assert.equal(groups.length, 14);
    const group = groups.at(-1);
    assert.equal(group.items.length, 1);
    const item = group.items[0];
    assert.match(item.name, /Astronote/);
    const links = [];
    item.render({
      setDesc: text => assert.match(text, /Astronote/),
      controlEl: { createEl: (tag, opts) => links.push([tag, opts]) }
    });
    assert.equal(links.length, 1);
    const [[tag, link]] = links;
    assert.equal(tag, "a");
    assert.equal(link.text, "example.org");
    assert.equal(link.attr.href, fundingUrl);
    assert.equal(link.attr.target, "_blank");
    assert.equal(link.attr.rel, "noopener noreferrer");
    assert.equal(JSON.stringify(plugin.settings), before);
  }
});

test("the shipped sponsor link points to the public creator profile", () => {
  const { plugin, local } = localizedPlugin("zh");
  plugin.manifest = require("../../manifest.json");
  plugin.settings = local.mergeSettings({});
  const tab = new local.MultiAISettingTab({}, plugin);
  const row = tab.getSettingDefinitions().at(-1).items[0];
  assert.equal(row.name, "赞助 Astronote");
  const hrefs = [];
  row.render({ setDesc: noop, controlEl: { createEl: (tag, opts) => hrefs.push(opts.attr.href) } });
  assert.deepEqual(hrefs, ["https://ifdian.net/a/apocalypse303"]);
});

// The command palette and the Hotkeys screen use the same plugin registrations.
async function commandFixture(t, beforeLoad) {
  const v = getView(), plugin = v.plugin;
  const commands = new Map(), icons = testIcons, cleanup = [];
  t.after(() => icons.clear());
  let ribbon, focused = 0;
  const hoverSources = [];
  const leaf = { view: v };
  Object.assign(v.app.workspace, {
    getLeavesOfType: () => [leaf], revealLeaf: async () => {}, on: noop,
    onLayoutReady: callback => callback(),
    getActiveViewOfType: () => ({ editor: {}, file: { extension: "md" } })
  });
  v.closePopover = noop;
  v.inputEl.focus = () => focused++;
  Object.assign(plugin, {
    app: v.app, loadSettings: async () => {}, addSettingTab: noop,
    manifest: require("../../manifest.json"),
    registerHoverLinkSource: (id, opts) => hoverSources.push([id, opts.display, opts.defaultMod]),
    registerView: noop, register: cb => cleanup.push(cb), registerEvent: noop,
    setupSelectionToolbar: noop, setupTranslatorOverlapGuard: noop,
    addRibbonIcon: id => { ribbon = id; },
    addCommand: cmd => {
      assert(!commands.has(cmd.id));
      assert(!Object.hasOwn(cmd, "hotkeys"));
      commands.set(cmd.id, cmd);
    }
  });
  if (beforeLoad) return beforeLoad({ v, plugin, commands });
  await plugin.onload();
  assert.deepEqual(hoverSources, [["multi-ai-sidebar", "Astronote", true]]);
  return { v, plugin, ribbon, icons, cleanup, commands, focus: () => focused,
    run: id => commands.get(id).callback() };
}

test("eleven unbound commands and one shared, disposable Astronote icon", async t => {
  const { commands, icons, cleanup, ribbon, v } = await commandFixture(t);
  assert.equal(commands.size, 11);
  assert.ok(commands.has("jump-to-latest"));
  for (const id of ["session-library", "save-research-note", "open-multi-ai-sidebar",
    "quote-selection-to-ai", "box-select-region-to-ai", "undo-astral-change"]) assert(commands.has(id));
  const manifest = require("../../manifest.json");
  assert.equal(manifest.id, "multi-ai-sidebar");
  assert.equal(manifest.name, "Astronote");
  assert.equal(v.getDisplayText(), manifest.name);
  assert.equal(ribbon, "multi-ai-sidebar-orbit");
  for (const id of ["open-multi-ai-sidebar", "quote-selection-to-ai", "undo-astral-change"]) {
    assert.ok(commands.get(id).name.includes(manifest.name), id);
  }
  assert.equal(v.getIcon(), ribbon);
  assert.equal(icons.size, 1);
  assert.match(icons.get(ribbon), /currentColor/);
  cleanup.forEach(fn => fn());
  assert.equal(icons.size, 0);
});

test("jump to latest reuses the visible chat without editing or submitting its draft", async t => {
  const { v, run } = await commandFixture(t);
  const conv = v.getCurrentConversation();
  let jumps = 0;
  v.messageScroll = { latest() { jumps++; } };
  v.inputEl.value = "Keep this draft";
  await run("jump-to-latest");
  assert.equal(jumps, 1);
  assert.equal(v.getCurrentConversation(), conv);
  assert.equal(v.inputEl.value, "Keep this draft");
});

test("focus keeps the current draft and new chat preserves the previous session", async t => {
  const { v, run, focus } = await commandFixture(t);
  const initial = v.getCurrentConversation();
  initial.messages.push({role: "user", content: "previous"});
  await run("focus-composer");
  assert.equal(v.getCurrentConversation(), initial);
  assert.equal(v.inputEl.value, "dummy prompt");
  assert.equal(focus(), 1);
  await run("new-chat");
  assert.notEqual(v.getCurrentConversation().id, initial.id);
  assert.equal(v.getCurrentConversation().messages.length, 0);
  assert.equal(initial.messages[0].content, "previous");
  assert.equal(focus(), 2);
});

test("latest reply opens only the review modal and ignores empty, pending and failed replies", async t => {
  const { v, run, plugin } = await commandFixture(t);
  const conv = v.getCurrentConversation();
  const seen = [];
  mockObs.Modal.prototype.open = function () { seen.push(this.content); };
  t.after(() => { delete mockObs.Modal.prototype.open; });
  run("preview-latest-reply");
  conv.messages.push({role:"assistant", content:"old"}, {role:"user",content:"pending"});
  run("preview-latest-reply");
  conv.messages.push({role:"assistant",content:"**Run failed**: unavailable"});
  run("preview-latest-reply");
  conv.messages.push({role:"assistant",content:"latest",reasoning:"hidden"});
  v.activeRunsByConv.set(conv.id, {});
  run("preview-latest-reply");
  v.activeRunsByConv.delete(conv.id);
  run("preview-latest-reply");
  v.app.workspace.getActiveViewOfType = () => ({file:{extension:"pdf"}});
  run("preview-latest-reply");
  assert.deepEqual(seen, ["latest"]);
  assert(!plugin.recentEdits?.length);
});

test("stop interrupts only the active chat, even with two simultaneous generations", async t => {
  const { v, run } = await commandFixture(t);
  const id = v.getCurrentConversation().id;
  v.syncBusyUiForCurrentConv = noop;
  v.renderQueueTray = noop;
  const current = new AbortController(), other = new AbortController();
  v.activeRunsByConv.set("background", {abortController: other});
  run("stop-current-generation");
  assert.equal(other.signal.aborted, false);
  v.activeRunsByConv.set(id,{abortController:current});
  run("stop-current-generation");
  assert.equal(current.signal.aborted,true);
  assert.equal(other.signal.aborted,false);
  assert(v.activeRunsByConv.has("background"));
  assert(!v.activeRunsByConv.has(id));
});

test("a layout placeholder restored after onLayoutReady is reused without forcing a new sidebar", async t => {
  let restored = false, created = 0;
  const { v, plugin } = await commandFixture(t);
  const leaf = { view: v };
  Object.assign(v.app.workspace, {
    getLeavesOfType: () => restored ? [leaf] : [],
    getRightLeaf: () => { created++; return null; }
  });
  const opened = plugin.activateView();
  await Promise.resolve();
  assert.equal(created, 0);
  restored = true;
  assert.equal(await opened, v);
  assert.equal(created, 0);
});

test("concurrent startup and explicit opens share one creation, even before the new view is indexed", async t => {
  const { v, plugin } = await commandFixture(t);
  const actions = [];
  let finish;
  const leaf = {
    view: v,
    setViewState: async opts => {
      actions.push(["create", opts.active]);
      await new Promise(resolve => { finish = resolve; });
    }
  };
  Object.assign(v.app.workspace, {
    getLeavesOfType: () => [],
    getRightLeaf: () => leaf,
    revealLeaf: async target => { assert.equal(target, leaf); actions.push(["show"]); }
  });
  const one = plugin.activateView(), two = plugin.activateView();
  await plugin._sidebarReady;
  await Promise.resolve();
  assert.deepEqual(actions, [["create", false]]);
  finish();
  assert.equal(await one, v);
  assert.equal(await two, v);
  assert.equal(actions.filter(([action]) => action === "create").length, 1);
  assert.equal(plugin._sidebarOpening, null);
});

test("a failed or unavailable right sidebar is retryable and an unloading view is not revealed", async t => {
  const { v, plugin } = await commandFixture(t);
  await plugin._sidebarReady;
  const workspace = v.app.workspace;
  workspace.getLeavesOfType = () => [];
  workspace.getRightLeaf = () => null;
  assert.equal(await plugin.activateView(), null);
  const leaf = { view: v, setViewState: async () => { throw new Error("host refused to open"); } };
  workspace.getRightLeaf = () => leaf;
  await assert.rejects(plugin.activateView(), /host refused/);
  assert.equal(plugin._sidebarOpening, null);
  leaf.setViewState = async opts => { assert.equal(opts.active, true); };
  assert.equal(await plugin.activateView(), v);
  workspace.revealLeaf = () => assert.fail("revealed after unload");
  leaf.setViewState = async () => {
    plugin.hideSelectionUi = noop;
    plugin.onunload();
  };
  assert.equal(await plugin.activateView(), null);
  assert.equal(await plugin.activateView(), null);
});

function delayedSettings(t) {
  return commandFixture(t, ({v,plugin,commands}) => {
    let resume, fail, started, reveals = 0, checked = 0;
    const loading = new Promise(resolve => { started = resolve; });
    plugin.hideSelectionUi = noop;
    plugin.loadSettings = () => new Promise((resolve,reject) => {
      resume = resolve;
      fail = reject;
      started();
    });
    const workspace = v.app.workspace;
    const getLeaves = workspace.getLeavesOfType;
    workspace.getLeavesOfType = (...args) => { checked++; return getLeaves(...args); };
    workspace.revealLeaf = async () => { reveals++; };
    const loaded = plugin.onload();
    const opened = plugin.activateView();
    return { v, plugin, commands, loading, loaded, opened,
      resume: () => resume(), fail: () => fail(new Error("settings unavailable")),
      counts: () => [checked,reveals] };
  });
}
test("early activation cannot open a tab before settings and view registration", async t => {
  const ctx = await delayedSettings(t);
  await ctx.loading;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ctx.counts(),[0,0]);
  assert.equal(ctx.commands.size,0);
  ctx.resume();
  await ctx.loaded;
  assert.equal(await ctx.opened,ctx.v);
  assert.equal(ctx.counts()[1],1);
  assert.equal(ctx.commands.size,11);
});
test("unloading during settings initialization cannot resurrect the sidebar", async t => {
  const ctx = await delayedSettings(t);
  await ctx.loading;
  ctx.plugin.onunload();
  ctx.resume();
  await ctx.loaded;
  assert.equal(await ctx.opened,null);
  await new Promise(resolve => setTimeout(resolve,10));
  assert.equal(ctx.commands.size,0);
  assert.deepEqual(ctx.counts(),[0,0]);
  assert.equal(await ctx.plugin.activateView(),null);
});
test("failed startup releases queued activations and does not register a partial plugin", async t => {
  const ctx = await delayedSettings(t);
  await ctx.loading;
  ctx.fail();
  await assert.rejects(ctx.loaded,/settings unavailable/);
  assert.equal(await ctx.opened,null);
  assert.equal(await ctx.plugin.activateView(),null);
  assert.equal(ctx.commands.size,0);
  assert.deepEqual(ctx.counts(),[0,0]);
});
