"use strict";
const { test, assert, vm, src, ctx, mocks, state } = require("../fixture.cjs");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

function diskFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astronote-edit-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "astronote-bin-"));
  const trash = {
    items: [],
    async trashItem(name) {
      assert.ok(name.startsWith(root + path.sep));
      trash.beforeMove?.(name);
      const dest = path.join(bin, String(trash.items.length));
      await fs.promises.rename(name, dest);
      trash.items.push(dest);
    }
  };
  const target = path.join(root, "draft.md");
  const before = "初稿\r\n";
  const next = "reviewed\r\n";
  const manual = "manual edit\r\n";
  const disk = Object.create(fs.promises);
  const nativeFs = { existsSync: fs.existsSync, statSync: fs.statSync, constants: fs.constants, promises: disk };
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^astronote-edit-[\w-]{6}$/);
    assert.equal(path.dirname(fs.realpathSync(bin)), fs.realpathSync(os.tmpdir()));
    assert.match(path.basename(bin), /^astronote-bin-[\w-]{6}$/);
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(target, before, { flag: "wx" });
  const electron = { shell: trash };
  const isolated = vm.createContext({
    ...ctx, module: { exports: {} },
    require: key => key === "electron" ? electron : key === "fs" ? nativeFs : key === "path" ? path : mocks[key],
  });
  vm.runInContext(src, isolated, { timeout: 2000, filename: "main.js" });
  const Plugin = isolated.module.exports;
  const api = Plugin._internals, plugin = new Plugin();
  plugin.settings = api.mergeSettings({ activeVendor: "ollama", activeWorkspace: root, permissionMode: "workspace-ask", includeActiveNote: false });
  const view = new api.MultiAISidebarView({}, plugin);
  view.app = { workspace: { getActiveFile: () => null }, vault: { configDir: ".obsidian", adapter: { basePath: path.join(root, "vault") } } };
  plugin.app = view.app;
  const run = { context: view.captureTurnContext("ollama") };
  view.requestWriteConfirmation = async () => true;
  const write = () => view.executeWorkspaceTool("write_file", { path: "draft.md", content: next }, run);
  const read = () => fs.readFileSync(target, "utf8");
  return { root, target, before, next, manual, view, run, disk, write, read, api, trash, electron };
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

test("a late edit through an old handle remains recoverable after publication", async t => {
  const { target, manual, disk, write, read, next, trash } = diskFixture(t);
  const fd = fs.openSync(target, "r+");
  let edited = false;
  const edit = () => {
    if (edited) return;
    edited = true;
    fs.ftruncateSync(fd);
    fs.writeSync(fd, manual, 0, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  };
  disk.unlink = async name => {
    if (path.basename(name) === "original") edit();
    return fs.promises.unlink(name);
  };
  // Finish the late edit immediately before the first directory move.
  disk.rename = async (from, to) => {
    if (from === to) edit();
    return fs.promises.rename(from, to);
  };
  trash.beforeMove = edit;
  const result = await write();
  if (!edited) fs.closeSync(fd);
  assert.equal(result.status, "updated");
  assert.ok(edited);
  assert.equal(read(), next);
  assert.equal(trash.items.length, 1);
  assert.equal(fs.readFileSync(path.join(trash.items[0], "original"), "utf8"), manual);
  assert.equal(JSON.parse(fs.readFileSync(path.join(trash.items[0], "target.json"), "utf8")).target, "draft.md");
});

test("new file creation publishes no partial bytes on a storage failure", async t => {
  const { target, root, view, disk, write, next } = diskFixture(t);
  fs.unlinkSync(target);
  let injected = 0;
  disk.writeFile = async (name, bytes, opts) => {
    if (bytes !== next) return fs.promises.writeFile(name, bytes, opts);
    injected++;
    await fs.promises.writeFile(name, "up", opts);
    throw Error("ENOSPC");
  };
  assert.ok((await write()).error);
  assert.equal(injected, 1);
  assert.equal(view.plugin.recentEdits?.length || 0, 0);
  assert.deepEqual(fs.readdirSync(root), []);
});

test("undo of a newly created file verifies the captured inode before trashing", async t => {
  const { target, read, manual, api, view, write, disk, trash } = diskFixture(t);
  fs.unlinkSync(target);
  assert.equal((await write()).status, "created");
  api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  let injected = false;
  const change = name => {
    if (name !== target || injected) return;
    fs.writeFileSync(target, manual);
    injected = true;
  };
  disk.rename = async (from, to) => { change(from); await fs.promises.rename(from, to); };
  trash.beforeMove = change;
  await assert.rejects(api.undoAstralEdit(view.plugin));
  assert.ok(injected);
  assert.equal(read(), manual);
  assert.equal(view.plugin.recentEdits.length, 1);
  assert.equal(trash.items.length, 0);
});

test("interrupted replacement records its target and supports explicit no-overwrite recovery", async t => {
  const { root, target, before, read, manual, write } = diskFixture(t);
  const { spawnSync } = require("node:child_process");
  const child = spawnSync(process.execPath, ["-e", [
    'const fs = require("node:fs");',
    'const rename = fs.promises.rename;',
    'fs.promises.rename = async (...args) => { await rename(...args); process.exit(79); };',
    'const {ctx,src,vm,mocks}=require("./tests/fixture.cjs");',
    'const host={...ctx,module:{exports:{}},require:key => key==="fs"?fs:key==="path"?require("node:path"):mocks[key]};',
    'vm.runInNewContext(src,host);',
    'host.module.exports._internals.replaceReviewedText({}, {external:process.argv[1]}, process.argv[2], "replacement", () => true);'
  ].join("\n"), target, before], { cwd: path.join(__dirname, "../.."), encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(child.status, 79, child.stderr);
  assert.equal(fs.existsSync(target), false);
  const folder = path.join(root, fs.readdirSync(root)[0]);
  const record = JSON.parse(fs.readFileSync(path.join(folder, "target.json"), "utf8"));
  assert.equal(record.target, "draft.md");
  assert.equal(record.version, 1);
  assert.ok((await write()).error, "Do not mask interrupted edits by recreating the same path");
  const recover = (...args) => spawnSync(process.execPath, ["scripts/recover.cjs", folder, ...args],
    { cwd: path.join(__dirname, "../.."), encoding: "utf8", windowsHide: true, timeout: 5000 });
  assert.equal(recover().status, 0);
  assert.equal(fs.existsSync(target), false);
  assert.equal(recover("--restore").status, 0);
  assert.equal(read(), before);
  fs.writeFileSync(target, manual);
  assert.notEqual(recover("--restore").status, 0);
  assert.equal(read(), manual);
  assert.equal(fs.readFileSync(path.join(folder, "original"), "utf8"), before);
});

test("an unavailable trash service retains the named backup without retrying a committed write", async t => {
  const { root, next, read, view, write, trash, before } = diskFixture(t);
  let attempts = 0;
  trash.trashItem = async () => { attempts++; throw Error("offline"); };
  assert.equal((await write()).status, "updated");
  assert.equal(attempts, 1);
  assert.equal(read(), next);
  assert.equal(view.plugin.recentEdits.length, 1);
  const folder = path.join(root, fs.readdirSync(root).find(n => n.startsWith(".astronote-edit-")));
  assert.equal(fs.readFileSync(path.join(folder, "original"), "utf8"), before);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "target.json"), "utf8")).target, "draft.md");
});

test("undo of an unchanged external creation can be retried when trash fails", async t => {
  const { root, target, read, api, view, write, next, trash } = diskFixture(t);
  fs.unlinkSync(target);
  assert.equal((await write()).status, "created");
  api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  trash.beforeMove = () => { throw Error("offline"); };
  await assert.rejects(api.undoAstralEdit(view.plugin));
  assert.equal(read(), next);
  assert.equal(view.plugin.recentEdits.length, 1);
  assert.deepEqual(fs.readdirSync(root), ["draft.md"]);
  trash.beforeMove = null;
  await api.undoAstralEdit(view.plugin);
  assert.equal(fs.existsSync(target), false);
  assert.equal(view.plugin.recentEdits.length, 0);
  assert.equal(fs.readFileSync(path.join(trash.items[0], "original"), "utf8"), next);
});

for (const op of ["create", "replace"]) {
  test(op + " can finish a recovered publication only when both names still match", async t => {
    const { root, target, before, next, read, write } = diskFixture(t);
    if (op === "create") fs.unlinkSync(target);
    const { spawnSync } = require("node:child_process");
    const child = spawnSync(process.execPath, ["-e", [
      'const fs = require("node:fs"), path = require("node:path"), link = fs.promises.link;',
      'fs.promises.link = async (src, dest) => { await link(src, dest); if (dest===process.argv[1]) process.exit(80); };',
      'const {ctx,src,vm,mocks}=require("./tests/fixture.cjs");',
      'const host={...ctx,module:{exports:{}},require:key => key==="fs"?fs:key==="path"?path:mocks[key]};',
      'vm.runInNewContext(src,host);',
      'const P=host.module.exports, p=new P(), root=path.dirname(process.argv[1]);',
      'p.settings=P._internals.mergeSettings({activeVendor:"ollama",activeWorkspace:root,permissionMode:"workspace-write",includeActiveNote:false});',
      'const v=new P._internals.MultiAISidebarView({},p);',
      'v.app={vault:{adapter:{basePath:path.join(root,"vault")}},workspace:{getActiveFile:()=>null}};',
      'v.executeWorkspaceTool("write_file",{path:"draft.md",content:"published"},{context:v.captureTurnContext("ollama")});'
    ].join("\n"), target], { cwd:path.join(__dirname,"../.."), encoding:"utf8", windowsHide:true, timeout:5000 });
    assert.equal(child.status, 80, child.stderr);
    assert.equal(read(), "published");
    assert.equal(fs.statSync(target).nlink, 2);
    const folder = path.join(root, fs.readdirSync(root).find(n => n.startsWith(".astronote-edit-")));
    const recover = (...args) => spawnSync(process.execPath, ["scripts/recover.cjs", folder, ...args],
      { cwd:path.join(__dirname,"../.."), encoding:"utf8", windowsHide:true, timeout:5000 });
    assert.equal(recover().status, 0);
    assert.equal(fs.statSync(target).nlink, 2);
    assert.equal(recover("--finish").status, 0);
    assert.equal(fs.statSync(target).nlink, 1);
    assert.equal(read(), "published");
    if (op === "replace") assert.equal(fs.readFileSync(path.join(folder, "original"), "utf8"), before);
    fs.writeFileSync(path.join(folder,"replacement"), "different", {flag:"wx"});
    assert.notEqual(recover("--finish").status, 0);
    assert.equal(fs.readFileSync(path.join(folder,"replacement"),"utf8"), "different");
    assert.equal((await write()).status, "updated");
    assert.equal(read(), next);
  });
}

test("Windows uses the host trash service once for external edits and creation undo", async t => {
  const { electron, trash, read, next, before, write, api, view, target } = diskFixture(t);
  let rendererCalls = 0;
  electron.remote = { shell: trash };
  electron.shell = { trashItem: async () => { rendererCalls++; throw Error("renderer unavailable"); } };
  assert.equal((await write()).status, "updated");
  assert.equal(read(), next);
  assert.equal(rendererCalls, 0);
  assert.equal(trash.items.length, 1);
  assert.equal(fs.readFileSync(path.join(trash.items[0], "original"), "utf8"), before);
  fs.unlinkSync(target);
  assert.equal((await write()).status, "created");
  api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  await api.undoAstralEdit(view.plugin);
  assert.equal(rendererCalls, 0);
  assert.equal(trash.items.length, 2);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.readFileSync(path.join(trash.items[1], "original"), "utf8"), next);
});

test("a failed host archive names the retained backup without retrying or blaming a conflict", async t => {
  const { electron, trash, read, write, next, before, root } = diskFixture(t);
  let attempts = 0;
  electron.remote = { shell: { trashItem: async () => { attempts++; throw Error("private-location"); } } };
  state.notices.length = 0;
  assert.equal((await write()).status, "updated");
  assert.equal(attempts, 1);
  assert.equal(trash.items.length, 0);
  assert.equal(read(), next);
  const folder = fs.readdirSync(root).find(s => s.startsWith(".astronote-edit-"));
  assert.equal(fs.readFileSync(path.join(root, folder, "original"), "utf8"), before);
  assert.ok(state.notices.at(-1).includes(folder));
  assert.match(state.notices.at(-1), /回收站/);
  assert.doesNotMatch(state.notices.at(-1), /冲突|private-location/);
});

test("a trash call that silently does nothing rolls creation back and keeps undo available", async t => {
  const { trash, target, write, read, next, api, view } = diskFixture(t);
  fs.unlinkSync(target);
  assert.equal((await write()).status, "created");
  api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  trash.trashItem = async () => {};
  await assert.rejects(api.undoAstralEdit(view.plugin), /回收站/);
  assert.equal(read(), next);
  assert.equal(view.plugin.recentEdits.length, 1);
});

test("an exception while undoing an external creation is actionable and does not expose raw errors", async t => {
  const { trash, target, write, read, next, api, view } = diskFixture(t);
  fs.unlinkSync(target);
  assert.equal((await write()).status, "created");
  api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  trash.trashItem = async () => { throw Error("private-location"); };
  await assert.rejects(api.undoAstralEdit(view.plugin), error => {
    assert.match(error.message, /回收站/);
    assert.doesNotMatch(error.message, /private-location/);
    return true;
  });
  assert.equal(read(), next);
  assert.equal(view.plugin.recentEdits.length, 1);
});

test("a Windows directory in use is retained without entering the interactive trash service", async t => {
  const { trash, disk, root, write, read, next, before } = diskFixture(t);
  const move = disk.rename;
  let probes = 0;
  disk.rename = async (from, to) => {
    if (from !== to) return move(from, to);
    probes++;
    throw Object.assign(new Error("directory in use"), { code: "EPERM" });
  };
  assert.equal((await write()).status, "updated");
  assert.equal(probes, 1);
  assert.equal(trash.items.length, 0);
  assert.equal(read(), next);
  const folder = fs.readdirSync(root).find(s => s.startsWith(".astronote-edit-"));
  assert.equal(fs.readFileSync(path.join(root, folder, "original"), "utf8"), before);
});

test("an open handle prevents creation undo until the file can be archived", async t => {
  const { trash, disk, target, write, read, next, api, view } = diskFixture(t);
  fs.unlinkSync(target);
  assert.equal((await write()).status, "created");
  api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  const move = disk.rename;
  disk.rename = async (from, to) => {
    if (from === to) throw Object.assign(new Error("in use"), { code: "EBUSY" });
    return move(from, to);
  };
  await assert.rejects(api.undoAstralEdit(view.plugin), /回收站/);
  assert.equal(trash.items.length, 0);
  assert.equal(read(), next);
  assert.equal(view.plugin.recentEdits.length, 1);
  disk.rename = move;
  await api.undoAstralEdit(view.plugin);
  assert.equal(view.plugin.recentEdits.length, 0);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.readFileSync(path.join(trash.items[0], "original"), "utf8"), next);
});

function changeWithUndo(t) {
  const f = diskFixture(t);
  f.api.WriteApprovalModal.prototype.open = function () { this.opts.onResolve(true); };
  f.undo = () => f.api.undoAstralEdit(f.view.plugin);
  f.second = () => f.view.executeWorkspaceTool("write_file",
    { path: "draft.md", content: "second" }, { context: f.view.captureTurnContext("ollama") });
  return f;
}

function holdFirstArchive(trash) {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const move = trash.trashItem;
  trash.trashItem = async name => {
    trash.trashItem = move;
    await move(name);
    started.resolve();
    await resume.promise;
  };
  return { entered: started.promise, release: resume.resolve };
}

test("undo follows publication order even if the first archive finishes last", async t => {
  const f = changeWithUndo(t);
  const wait = holdFirstArchive(f.trash);
  const first = f.write();
  await wait.entered;
  try { assert.equal((await f.second()).status, "updated"); }
  finally { wait.release(); }
  assert.equal((await first).status, "updated");
  assert.equal(f.read(), "second");
  await f.undo();
  assert.equal(f.read(), f.next);
  await f.undo();
  assert.equal(f.read(), f.before);
  assert.equal(f.view.plugin.recentEdits.length, 0);
});

test("undo consumes only its own entry if a new edit arrives during archive", async t => {
  const f = changeWithUndo(t);
  fs.unlinkSync(f.target);
  assert.equal((await f.write()).status, "created");
  const wait = holdFirstArchive(f.trash);
  const undo = f.undo();
  await wait.entered;
  try { assert.equal((await f.second()).status, "created"); }
  finally { wait.release(); }
  await undo;
  assert.equal(f.view.plugin.recentEdits.length, 1);
  assert.equal(f.read(), "second");
  await f.undo();
  assert.equal(f.view.plugin.recentEdits.length, 0);
  assert.equal(fs.existsSync(f.target), false);
});

for (const op of ["remove", "replace"]) {
  test(op + " handles an archive that moves the backup then reports an error", async t => {
    const f = changeWithUndo(t);
    const move = f.trash.trashItem;
    f.trash.trashItem = async name => { await move(name); throw Error("lost acknowledgement"); };
    if (op === "remove") fs.unlinkSync(f.target);
    state.notices.length = 0;
    assert.equal((await f.write()).status, op === "remove" ? "created" : "updated");
    if (op === "remove") await f.undo();
    assert.equal(f.view.plugin.recentEdits.length, op === "remove" ? 0 : 1);
    assert.equal(f.trash.items.length, 1);
    assert.equal(fs.readFileSync(path.join(f.trash.items[0], "original"), "utf8"), op === "remove" ? f.next : f.before);
    assert.match(state.notices.join(" "), /回收站/);
    assert.doesNotMatch(state.notices.join(" "), /astronote-edit-|lost acknowledgement/);
  });
}

for (const op of ["create", "replace", "rollback", "offline"]) {
  test(op + " preserves a locked hard link and supports exact cleanup after unlock", async t => {
    const f = changeWithUndo(t);
    if (op !== "replace") fs.unlinkSync(f.target);
    const rollback = ["rollback", "offline"].includes(op);
    const artifact = rollback ? "original" : "replacement";
    if (rollback) {
      assert.equal((await f.write()).status, "created");
      f.trash.beforeMove = () => { throw Error("in use"); };
    }
    f.disk.unlink = async name => {
      if (path.basename(name) === artifact && fs.existsSync(f.target) && fs.statSync(f.target).nlink === 2)
        throw Object.assign(new Error("locked by editor"), { code: "EBUSY" });
      await fs.promises.unlink(name);
    };
    state.notices.length = 0;
    if (rollback) await assert.rejects(f.undo(), /astronote-edit-/);
    else assert.equal((await f.write()).status, op === "create" ? "created" : "updated");
    assert.equal(f.read(), f.next);
    const dir = path.join(f.root, fs.readdirSync(f.root).find(n => n.startsWith(".astronote-edit-")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "target.json"), "utf8")).target, "draft.md");
    if (!rollback) assert.ok(state.notices.at(-1).includes(path.basename(dir)));
    assert.equal(fs.statSync(f.target).nlink, 2);
    assert.equal(f.view.plugin.recentEdits.length, 1);
    await assert.rejects(f.undo());
    assert.equal(fs.statSync(f.target).nlink, 2);
    f.disk.unlink = fs.promises.unlink;
    f.trash.beforeMove = null;
    if (op === "rollback") {
      const third = path.join(f.root, "third");
      fs.linkSync(f.target, third);
      await assert.rejects(f.undo());
      assert.equal(fs.statSync(f.target).nlink, 3);
      assert.equal(f.read(), f.next);
      fs.unlinkSync(third);
    }
    if (op === "offline") {
      const finish = () => require("node:child_process").spawnSync(process.execPath,
        ["scripts/recover.cjs", dir, "--finish"], { cwd:path.join(__dirname,"../.."), encoding:"utf8", windowsHide:true, timeout:5000 });
      const other = path.join(f.root, "third");
      fs.linkSync(f.target, other);
      assert.notEqual(finish().status, 0);
      fs.unlinkSync(other);
      assert.equal(finish().status, 0);
      assert.equal(f.read(), f.next);
      assert.equal(fs.statSync(f.target).nlink, 1);
      fs.writeFileSync(path.join(dir, artifact), f.manual, { flag: "wx" });
      assert.notEqual(finish().status, 0);
      assert.equal(fs.readFileSync(path.join(dir, artifact), "utf8"), f.manual);
      return;
    }
    await f.undo();
    assert.equal(f.view.plugin.recentEdits.length, 0);
    if (op === "replace") {
      assert.equal(f.read(), f.before);
      assert.equal(fs.readFileSync(path.join(dir, "original"), "utf8"), f.before);
    } else assert.equal(fs.existsSync(f.target), false);
  });
}
