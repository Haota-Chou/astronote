"use strict";

const { assert, I, state, test } = require("../fixture.cjs");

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
