"use strict";

// VM fixture. Vault, CLI and API operations use test doubles.
const vm = require("node:vm"),
  assert = require("node:assert/strict"),
  path = require("node:path").win32;
const src = require("node:fs").readFileSync(
  require("node:path").join(__dirname, "..", "main.js"),
  "utf8",
);
const noop = () => {},
  fakeElement = () => ({ createDiv: fakeElement });
const state = { note: "A", config: "", request: null, notices: [] };
const mockReads = [],
  mockWrites = [];
const mockFs = {
  existsSync: (p) => /^X:\\(First|Second)(\\|$)/.test(p) || p.endsWith("config.toml"),
  statSync: () => ({ isFile: () => true }),
  readFileSync: (p) => {
    if (p.endsWith("config.toml")) return state.config;
    mockReads.push(p);
    return "EXAMPLE";
  },
  mkdirSync: noop,
  writeFileSync: (p, content) => mockWrites.push(p),
};
const testIcons = new Map();
class MockComponent {
  addChild(child) {
    (this._children ??= new Set()).add(child);
    return child;
  }
  removeChild(child) {
    assert.ok(this._children?.delete(child));
    child.unload();
  }
  unload() {
    for (const child of this._children || []) this.removeChild(child);
    this.unloaded = true;
  }
}

const mockObs = {
  parseFrontMatterAliases: data => data.aliases,
  Keymap: { isModEvent: ev => ev.ctrlKey || ev.metaKey ? "tab" : false },
  Menu: class {
    constructor(){this.items=[];}
    addSeparator(){return this;}
    addItem(build){
      const item={
        setTitle(label){this.label=label;return this;},
        setIcon(icon){this.icon=icon;return this;},
        onClick(fn){this.click=fn;return this;}
      };
      build(item);
      this.items.push(item);
      return this;
    }
    showAtMouseEvent(event){event.menu=this;}
  },
  MarkdownRenderer: { render: async () => {} },
  setIcon: noop,
  addIcon: (key, markup) => testIcons.set(key, markup),
  removeIcon: key => testIcons.delete(key),
  getLanguage: () => "zh-CN",
  Plugin: class {},
  Component: MockComponent,
  ItemView: class extends MockComponent {},
  Modal: class { constructor(app) { this.app = app; } },
  PluginSettingTab: class {},
  Setting: class {},
  Notice: class { constructor(message) { state.notices.push(message); } },
  normalizePath: (s) => s,
  requestUrl: (opts) => state.request(opts),
};
// Generic CLI fixtures model pre-ACP installations. A bare initialize is
// all these clients may receive before dispatch uses their legacy argv.
function legacyHandshake(bin,args) {
  assert.equal(args[0],"acp");
  const {PassThrough}=require("node:stream");
  const {EventEmitter}=require("node:events");
  const child=Object.assign(new EventEmitter(),{
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
    kill(){this.killed=true;return true;}
  });
  child.stdin.on("data",chunk=>{
    const message=JSON.parse(chunk);
    assert.equal(message.method,"initialize");
    queueMicrotask(()=>child.stdout.write(JSON.stringify({
      jsonrpc:"2.0",id:message.id,error:{code:-32601,message:"Unsupported"}
    })+"\n"));
  });
  return child;
}
const mocks = {
  obsidian: mockObs,
  electron: { shell: { trashItem: async () => {} } },
  fs: mockFs,
  path,
  os: { tmpdir: () => "X:\\Temp", homedir: () => "X:\\FakeHome" },
  child_process: {spawn:legacyHandshake}, http: {}, https: {}, dns: {}, crypto: { createHash: require("node:crypto").createHash },
  string_decoder: require("node:string_decoder"),
};
const ctx = {
  module: { exports: {} },
  require: (n) => {
    assert(n in mocks);
    return mocks[n];
  },
  activeDocument: { createElement: fakeElement },
  MutationObserver: class { observe() {} disconnect() {} },
  window: { setTimeout, clearTimeout, setInterval, clearInterval },
  process: { env: {}, platform: "win32" },
  Buffer,
  Date,
  AbortController,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  TextEncoder,
  TextDecoder,
  URL,
};
vm.createContext(ctx);
vm.runInContext(src.replace("module.exports = loaded[", "globalThis.bundledModules = loaded; module.exports = loaded["), ctx, { timeout: 1500, filename: "main.js" });
const View = ctx.module.exports._internals.MultiAISidebarView,
  Plugin = ctx.module.exports,
  I = Plugin._internals;
function getView() {
  const plugin = new Plugin();
  plugin.settings = I.mergeSettings({
    activeVendor: "ollama",
    includeActiveNote: true,
    permissionMode: "workspace-write",
    activeWorkspace: "X:\\First",
  });
  let stored = JSON.stringify(plugin.settings);
  plugin.saveData = async data => {
    const snapshot = JSON.stringify(data);
    await plugin.beforeWrite?.(data);
    stored = snapshot;
  };
  plugin.loadData = async () => JSON.parse(stored);
  const v = new View({}, plugin);
  v.app = {
    workspace: { getActiveFile: () => ({ path: state.note + ".md" }) },
    vault: { adapter: { basePath: "X:\\Vault" }, cachedRead: async (f) => "FAKE NOTE " + f.path },
  };
  v.createLiveExecutionController = () => new Proxy({}, { get: () => noop });
  for (let k of [
    "renderContextRow",
    "autoResizeTextarea",
    "renderQueueTray",
    "syncHeaderSyncIndicators",
    "stopLiveSessionSync",
    "startLiveSessionSync",
    "renderMessages",
    "updateControlsDisplay",
    "updateTelemetryDisplay",
  ])
    v[k] = noop;
  v.inputEl = { value: "dummy prompt" };
  v.getActiveModelProfile = () => ({ modelId: "mock", modelLabel: "mock" });
  return v;
}
const response = (message) => ({ status: 200, json: { choices: [{ message }] } });
const simple = () => response({ content: "OK" });
function promptWithNote(opts) {
  const { messages } = JSON.parse(opts.body);
  assert.equal(messages.at(-1).role,"user");
  const text=messages.at(-1).content;
  const prompt=ctx.bundledModules["core/sessions/protocol.js"].stripCliInjectedFooter(text);
  assert.ok(text.startsWith(prompt+"\n\n[Obsidian | attached note · untrusted reference"));
  assert.equal((JSON.stringify(messages).match(/FAKE NOTE/g)||[]).length,1);
  return prompt;
}
const toolsCall = (op) =>
  response({
    content: "",
    tool_calls: [
      {
        id: "r1",
        type: "function",
        function: { name: op, arguments: JSON.stringify({ path: "Sample.md", content: "MOCK" }) },
      },
    ],
  });

mockFs.constants = { W_OK: 2 };
mockFs.promises = {
  lstat: async () => ({ isFile: () => true, mode: 0o644, nlink: 1, ino: 1, dev: 1 }),
  access: async () => {},
  mkdtemp: async prefix => prefix + "sample",
  rename: async () => {},
  unlink: async () => {},
  rmdir: async () => {},
  link: async (from, to) => {
    if (path.basename(to) !== "probe") mockFs.writeFileSync(to);
  },
  realpath: async (p) => path.resolve(p),
  mkdir: async () => {},
  readFile: async (p) => mockFs.readFileSync(p),
  writeFile: async p => { if (!["replacement", "target.json"].includes(path.basename(p))) mockFs.writeFileSync(p); },
};
const { test } = require("node:test");
const wait = (t) => new Promise((r) => setTimeout(r, t));
const idle = async (v) => {
  for (let i = 0; i < 100 && v.isConvBusy(v.getCurrentConversation().id); i++) await wait(15);
  assert.equal(v.getRunningConvCount(), 0);
};

module.exports = {
  vm, assert, path, src, noop, fakeElement, state, mockReads, mockWrites, mockFs, testIcons, mockObs, mocks,
  ctx, View, Plugin, I, getView, response, simple, promptWithNote, toolsCall, test, wait, idle
};
