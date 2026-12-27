"use strict";
const { test, assert, vm, src, ctx, mocks } = require("../fixture.cjs");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

function diskFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astronote-edit-"));
  const target = path.join(root, "draft.md");
  const before = "初稿\r\n";
  const next = "reviewed\r\n";
  const manual = "manual edit\r\n";
  const disk = Object.create(fs.promises);
  const nativeFs = { existsSync: fs.existsSync, statSync: fs.statSync, constants: fs.constants, promises: disk };
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^astronote-edit-[\w-]{6}$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(target, before, { flag: "wx" });
  const isolated = vm.createContext({
    ...ctx, module: { exports: {} },
    require: key => key === "fs" ? nativeFs : key === "path" ? path : mocks[key],
  });
  vm.runInContext(src, isolated, { timeout: 2000, filename: "main.js" });
  const Plugin = isolated.module.exports;
  const api = Plugin._internals, plugin = new Plugin();
  plugin.settings = api.mergeSettings({ activeVendor: "ollama", activeWorkspace: root, permissionMode: "workspace-ask", includeActiveNote: false });
  const view = new api.MultiAISidebarView({}, plugin);
  view.app = { workspace: { getActiveFile: () => null }, vault: { configDir: ".obsidian", adapter: { basePath: path.join(root, "vault") } } };
  const run = { context: view.captureTurnContext("ollama") };
  view.requestWriteConfirmation = async () => true;
  const write = () => view.executeWorkspaceTool("write_file", { path: "draft.md", content: next }, run);
  const read = () => fs.readFileSync(target, "utf8");
  return { root, target, before, next, manual, view, run, disk, write, read, api };
}

test("external edit between content check and replacement is preserved", async t => {
  const { disk, root, view, target, next, manual, write, read } = diskFixture(t);
  let injected = 0;
  // Original overwrite and staged replacement must both tolerate a competing writer.
  for (const method of ["writeFile", "rename"]) {
    disk[method] = async (file, ...args) => {
      if (!injected && file === target && (method === "rename" || args[0] === next)) {
        fs.writeFileSync(target, manual);
        injected++;
      }
      return fs.promises[method](file, ...args);
    };
  }
  const response = await write();
  assert.equal(injected, 1);
  assert.equal(read(), manual);
  assert.match(response.error, /目标已更改/);
  assert.equal(view.plugin.recentEdits?.length || 0, 0);
  assert.deepEqual(fs.readdirSync(root), ["draft.md"]);
});

for (const mode of ["cancel", "existing", "write-error", "unsupported"]) {
  test("external publication / " + mode + " / preserve the author's bytes", async t => {
    const { root, target, before, manual, view, run, disk, write, read, api } = diskFixture(t);
    let injected = 0;
    disk.rename = async (...args) => {
      await fs.promises.rename(...args);
      if (mode === "cancel") { run.userAborted = true; injected++; }
    };
    disk.link = async (from, to) => {
      if (mode === "unsupported") { injected++; throw new Error("No links"); }
      if (to === target && path.basename(from) === "replacement") {
        if (mode === "existing") { fs.writeFileSync(target, manual, { flag: "wx" }); injected++; }
        if (mode === "write-error") { injected++; throw new Error("Write failed"); }
      }
      return fs.promises.link(from, to);
    };
    const result = await write();
    assert.equal(injected, 1);
    assert.ok(result.error);
    assert.equal(view.plugin.recentEdits?.length || 0, 0);
    assert.equal(read(), mode === "existing" ? manual : before);
    if (mode === "existing") {
      const dir = fs.readdirSync(root).find(n => n.startsWith(".astronote-edit-"));
      assert.ok(dir && result.error.includes(dir));
      assert.equal(fs.readFileSync(path.join(root, dir, "original"), "utf8"), before);
      assert.equal(api.resolvePathInsideRoot(root, dir + "/original").ok, false);
    } else {
      assert.deepEqual(fs.readdirSync(root), ["draft.md"]);
    }
  });
}

test("external replacement and undo share conflict detection", async t => {
  const { root, target, before, next, manual, view, write, read, api } = diskFixture(t);
  assert.equal((await write()).status, "updated");
  assert.equal(read(), next);
  const edit = view.plugin.recentEdits[0];
  fs.writeFileSync(target, manual);
  await assert.rejects(api.replaceReviewedText(view.app, edit, next, before, () => true), /目标已更改/);
  assert.equal(read(), manual);
  fs.writeFileSync(target, next);
  await api.replaceReviewedText(view.app, edit, next, before, () => true);
  assert.equal(read(), before);
  assert.deepEqual(fs.readdirSync(root), ["draft.md"]);
});
