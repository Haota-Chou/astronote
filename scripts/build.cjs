"use strict";

const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const manifest = require("../manifest.json");
const pkg = require("../package.json");
const root = path.join(__dirname, "..");
const source = path.join(root, "src", "main.js");

// No bundler or code generation. Preserve the source bytes on all platforms.
assert.equal(manifest.id, pkg.name);
assert.equal(manifest.version, pkg.version);
assert.ok(fs.statSync(path.join(root, "styles.css")).size > 0);
fs.copyFileSync(source, path.join(root, "main.js"));
