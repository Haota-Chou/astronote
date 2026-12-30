"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compile } = require("../../scripts/build.cjs");
const root = path.resolve(__dirname, "../../src");

test("the build rejects missing named exports even outside the initially visible UI", t => {
  const read = fs.readFileSync;
  let changed = false;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    const data = read(name, ...args);
    if (name !== path.join(root, "infrastructure/folders.js")) return data;
    const result = data.replace(/module\.exports\s*=\s*\{[^}]+\}/, "module.exports = {}");
    changed = data !== result;
    return result;
  });
  assert.throws(() => compile(), /Missing export.*folders/);
  assert.ok(changed);
});

test("a commented or quoted require cannot bring an unreferenced module into the bundle", t => {
  const read = fs.readFileSync, list = fs.readdirSync;
  let visited = false;
  t.mock.method(fs, "readdirSync", (name, ...args) => {
    const files = list(name, ...args);
    return name === root ? files.concat("stray.js") : files;
  });
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    if (name === path.join(root, "stray.js")) {
      visited = true;
      return '"use strict";\nglobalThis.unintended = true;\nmodule.exports = {};\n';
    }
    const data = read(name, ...args);
    return name === path.join(root, "main.js") ? data + '\n// require("./stray.js")\n' : data;
  });
  assert.throws(() => compile(), /Unreachable source|Unexpected require/);
  assert.equal(visited, false);
});

test("the installable entry carries the project license and all upstream notices verbatim", () => {
  const js = fs.readFileSync(path.join(root, "..", "main.js"), "utf8");
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    const text = fs.readFileSync(path.join(root, "..", file), "utf8").replace(/\r\n/g, "\n").trim();
    assert.ok(js.includes(text), "Missing or changed " + file);
  }
  assert.ok(js.includes("Copyright (c) 2026 Haota-Chou"));
  assert.ok(js.includes("Copyright (c) 2023 LobeHub"));
  assert.ok(js.includes("Copyright (c) 2023-2025 The Ratatui Developers"));
  assert.equal(js.split("Permission is hereby granted, free of charge").length - 1, 3);
});

test("distribution fails if a license is truncated, lacks attribution or can end the comment", t => {
  const read = fs.readFileSync;
  let target, transform;
  t.mock.method(fs, "readFileSync", (name, ...args) => {
    const text = read(name, ...args);
    return name === path.join(root, "..", target) ? transform(text) : text;
  });
  const reject = (file, change) => {
    target = file;
    transform = change;
    assert.throws(() => compile(), /Invalid distribution notice/);
  };
  reject("LICENSE", text => text.slice(0, 100));
  reject("THIRD_PARTY_NOTICES.md", text => text.replace("Copyright (c) 2023 LobeHub", ""));
  reject("THIRD_PARTY_NOTICES.md", text => text.replace("END OF TERMS AND CONDITIONS", ""));
  reject("THIRD_PARTY_NOTICES.md", text => text.split("## Ratatui")[0]);
  reject("THIRD_PARTY_NOTICES.md", text => text + "\n*/\n");
});
