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
