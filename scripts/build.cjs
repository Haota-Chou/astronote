"use strict";

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const manifest = require("../manifest.json");
const pkg = require("../package.json");
const root = path.join(__dirname, "..");
const js = path.join(root, "src", "astronote.js");
const css = path.join(root, "src", "astronote.css");

// No bundler or code generation. Preserve the source bytes on all platforms.
assert.equal(manifest.id, pkg.name);
assert.equal(manifest.version, pkg.version);
assert.ok(fs.statSync(js).size > 0);
assert.ok(fs.statSync(css).size > 0);
fs.copyFileSync(js, path.join(root, "main.js"));
fs.copyFileSync(css, path.join(root, "styles.css"));
