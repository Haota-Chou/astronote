"use strict";
const { assert, test, ctx, vm, mocks, src } = require("../fixture.cjs");
const fs = require("node:fs"), path = require("node:path");
const { catalog } = require("../../src/i18n/catalog.js");

test("only the four history markers are available before a locale is used", () => {
  let built = 0;
  const entry = catalog({ "New chat": "新对话" }, () => { built++; return { title: "标题" }; });
  assert.equal(entry.labels["New chat"], "新对话");
  assert.equal(built, 0);
  const first = entry.load();
  assert.equal(entry.load(), first);
  assert.equal(built, 1);
  assert.deepEqual(first, { title: "标题", "New chat": "新对话" });
});

test("loading English or Chinese and matching a historical title does not build other dictionaries", () => {
  const loads = [];
  const message = "if (!table) table = Object.assign(build(), labels);";
  assert.ok(src.includes(message));
  const code = src.replace(message, "if (!table) loads.push(labels); " + message);
  function load(language) {
    const runtime = vm.createContext({
      ...ctx, module: { exports: {} }, loads,
      require: name => name === "obsidian" ? { ...mocks.obsidian, getLanguage: () => language } : mocks[name]
    });
    vm.runInContext(code, runtime, { timeout: 1800 });
    return runtime.module.exports._internals;
  }
  const lib = load("en");
  assert.equal(lib.conversationTitle({ title: "Neuer Chat 2" }), "New chat 2");
  assert.equal(load("zh-CN").conversationTitle({ title: "Neuer Chat 2" }), "新对话 2");
  assert.equal(loads.length, 0);
  const langs = Object.keys(lib.TRANSLATIONS);
  assert.equal(langs.length, 6);
  assert.equal(loads.length, 0);
  const de = lib.TRANSLATIONS.de;
  assert.equal(de["New chat"], "Neuer Chat");
  assert.equal(de, lib.TRANSLATIONS.de);
  assert.equal(loads.length, 1);
  for (const code of langs) assert.ok(Object.keys(lib.TRANSLATIONS[code]).length > 600);
  assert.equal(loads.length, 6);
});

function verifyTriplet() {
  const root = path.resolve(__dirname, "../..");
  const files = Object.fromEntries(["main.js", "styles.css", "manifest.json"].map(name => [name, fs.readFileSync(path.join(root, name))]));
  const manifest = { ...JSON.parse(files["manifest.json"]), dir: path.basename(root) };
  const plugin = { manifest, app: { vault: { adapter: { getBasePath: () => path.dirname(root) } } } };
  const buffers = [];
  const disk = {
    ...mocks.fs,
    realpathSync: { native: dir => dir },
    lstatSync: file => ({ isFile: () => true, isSymbolicLink: () => false, size: files[path.basename(file)].length }),
    readFileSync: (file, encoding) => {
      const name = path.basename(file);
      if (!encoding) buffers.push(name);
      const bytes = files[name];
      return encoding ? bytes.toString(encoding) : bytes;
    }
  };
  // The shared sidebar fixture emulates Windows. This test uses the path
  // semantics of the clean checkout that actually provided the three files.
  const runtime = vm.createContext({
    ...ctx, module: { exports: {} },
    require: n => n === "fs" ? disk : n === "path" ? path : mocks[n]
  });
  vm.runInContext(src.replace("module.exports = loaded[", "globalThis.bundle = loaded; module.exports = loaded["), runtime, { timeout: 1800 });
  const info = runtime.bundle["infrastructure/storage/build-info.js"];
  return { check: () => info.checkBuild(plugin), files, buffers, manifest, disk };
}

test("build verification checks exact bytes including multibyte source and both sides of the marker", () => {
  const { check, files, buffers } = verifyTriplet();
  assert.equal(check().matches, true);
  assert.deepEqual(buffers.sort(), ["main.js", "manifest.json", "styles.css"]);
  const main = files["main.js"];
  for (const pos of [0, main.length - 1, main.indexOf(Buffer.from("新对话"))]) {
    assert.ok(pos >= 0);
    files["main.js"] = Buffer.from(main);
    files["main.js"][pos] ^= 1;
    assert.equal(check().main, false);
    assert.equal(check().matches, false);
  }
  files["main.js"] = main;
  assert.equal(check().matches, true);
  files["styles.css"] = Buffer.concat([files["styles.css"], Buffer.from("\n")]);
  const changed = check();
  assert.ok(changed.main && !changed.styles && !changed.matches);
});

test("a stale manifest, changed fingerprint, oversized file or symlink cannot pass verification", () => {
  const { check, manifest, files, disk } = verifyTriplet();
  const saved = manifest.version;
  manifest.version = "0.0.0";
  assert.equal(check().matches, false);
  manifest.version = saved;
  const raw = files["main.js"];
  const pos = raw.indexOf(Buffer.from(saved + "|"));
  assert.ok(pos >= 0);
  files["main.js"] = Buffer.from(raw);
  files["main.js"][pos] ^= 1;
  assert.equal(check().main, false);
  files["main.js"] = raw;
  assert.equal(check().matches, true);
  for (const symlink of [true, false]) {
    disk.lstatSync = () => ({ isFile: () => true, isSymbolicLink: () => symlink, size: symlink ? 1 : 16 * 1024 * 1024 + 1 });
    assert.equal(check().matches, false);
  }
});

test("build verification accepts one exact Obsidian community installer footer", () => {
  const { check, files, buffers } = verifyTriplet();
  const original = files["main.js"];
  files["main.js"] = Buffer.concat([original, Buffer.from("\n/* nosourcemap */")]);
  const installed = check();
  assert.equal(installed.main, true);
  assert.equal(installed.matches, true);
  assert.deepEqual(buffers.sort(), ["main.js", "manifest.json", "styles.css"]);
  files["main.js"] = original;
  assert.equal(check().matches, true);
});

test("the community footer cannot hide byte changes, extra content or a mixed installation", () => {
  const { check, files, manifest } = verifyTriplet();
  const original = files["main.js"];
  const footer = Buffer.from("\n/* nosourcemap */");
  const shipped = Buffer.concat([original, footer]);
  for (const bytes of [
    Buffer.concat([shipped, footer]),
    Buffer.concat([shipped, Buffer.from("\n")]),
    Buffer.concat([shipped, Buffer.from("alert(1)")]),
    Buffer.concat([original, Buffer.from("\r\n/* nosourcemap */")]),
    Buffer.concat([original, Buffer.from("\n/* noSourcemap */")]),
    Buffer.concat([original, Buffer.from(" "), footer]),
    Buffer.concat([footer, original]),
    shipped.subarray(0, -1)
  ]) {
    files["main.js"] = bytes;
    assert.equal(check().main, false);
  }
  for (const position of [0, original.indexOf(Buffer.from(manifest.version + "|")), original.length - 1]) {
    assert.ok(position >= 0);
    files["main.js"] = Buffer.from(shipped);
    files["main.js"][position] ^= 1;
    assert.equal(check().matches, false);
  }
  files["main.js"] = shipped;
  files["styles.css"] = Buffer.concat([files["styles.css"], footer]);
  const changed = check();
  assert.ok(changed.main && !changed.styles && !changed.matches);
  manifest.version = "0.0.0";
  assert.equal(check().manifest, false);
});
