"use strict";

// The plugin is distributed as one CommonJS entry. Preserve each module's
// source verbatim and supply only its declared local dependencies at load time.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Script } = require("node:vm");
const root = path.resolve(__dirname, "..");
const src = path.join(root, "src");
const hosts = new Set(["obsidian", "electron", "fs", "path", "os", "child_process", "string_decoder", "crypto", "http", "https", "dns", "net", "tls"]);
const read = name => fs.readFileSync(path.join(src, name), "utf8").replace(/\r\n/g, "\n");

// This repository uses a small CommonJS subset. Only declarations in the
// contiguous header can create local edges. Never treat prose as executable.
function declarations(code, id) {
  const header = /^"use strict";\s*/.exec(code);
  assert(header, "Expected strict module: " + id);
  const importLine = /const\s+(\{[\w\s,:]*\}|\w+)\s*=\s*require\("([^"]+)"\);\s*/y;
  const entries = [];
  let offset = header[0].length;
  while (offset < code.length) {
    importLine.lastIndex = offset;
    const match = importLine.exec(code);
    if (!match) break;
    entries.push([match[1], match[2]]);
    offset = importLine.lastIndex;
  }
  // Optional host functionality stays lazy. No local require outside the header.
  let body = code.slice(offset);
  const lazy = /^infrastructure\/net-[a-z-]+\.js$/.test(id) ? ["electron","http","https","net","tls","dns"] :
    id === "infrastructure/documents/remote.js" ? ["https","dns"] :
    id === "infrastructure/media-local-access.js" ? ["http","https","dns"] :
    id === "infrastructure/media-request.js" ? ["http","https"] : ["electron"];
  for (const spec of lazy) {
    const call = 'require("' + spec + '")';
    if (body.includes(call)) entries.push([spec, spec]);
    body = body.replaceAll(call, "");
  }
  assert(!/\brequire\s*\(/.test(body), "Unexpected require in " + id);
  return entries;
}

function keys(fields) {
  return fields.split(",").map(s => s.split(":")[0].trim()).filter(Boolean);
}

function exportedNames(code, id) {
  if (id === "main.js") return new Set();
  const end = /(?:^|\n)module\.exports\s*=\s*\{([\w\s,:]*)\};\s*$/.exec(code);
  assert(end, "Expected named exports in " + id);
  return new Set(keys(end[1]));
}

function distributionNotice(file, required, mitCopies) {
  const text = fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n").trim();
  const normalized = text.replace(/\s+/g, " ");
  const valid = !text.includes("*/") && required.every(part => normalized.includes(part));
  const grants = normalized.split("Permission is hereby granted, free of charge").length - 1;
  const disclaimers = normalized.split("OTHER DEALINGS IN THE SOFTWARE.").length - 1;
  assert(valid && grants === mitCopies && disclaimers === mitCopies, "Invalid distribution notice: " + file);
  return text;
}

function compile() {
  const manifest = require("../manifest.json");
  const pkg = require("../package.json");
  const lock = require("../package-lock.json");
  assert.equal(manifest.id, "multi-ai-sidebar");
  for (const item of [pkg, lock, lock.packages[""]]) {
    assert.equal(manifest.id, item.name);
    assert.equal(manifest.version, item.version);
  }
  const all = fs.readdirSync(src, { recursive: true }).map(file => file.replaceAll("\\", "/"));
  const modules = new Map();
  const active = new Set();
  function visit(id) {
    if (modules.has(id)) return;
    assert(!active.has(id), "Circular dependency: " + [...active, id].join(" -> "));
    assert(all.includes(id) && id.endsWith(".js"), "Unknown module: " + id);
    active.add(id);
    const code = read(id);
    assert(code.trim(), "Empty module: " + id);
    const imports = {};
    for (const [binding, spec] of declarations(code, id)) {
      if (hosts.has(spec)) {
        if (id.startsWith("core/")) assert.equal(spec, "path", "Host dependency in " + id);
        imports[spec] = null;
        continue;
      }
      assert(/^\.\.?\//.test(spec), "Unknown external: " + spec);
      const dep = path.posix.join(path.posix.dirname(id), spec);
      if (id.startsWith("core/")) assert(/^(core\/|i18n\/|constants\.js$)/.test(dep), id + " imports " + dep);
      if (!/^(ui\/|main\.js$|plugin\.js$)/.test(id)) assert(!dep.startsWith("ui/"), id + " imports " + dep);
      visit(dep);
      assert(binding.startsWith("{"), "Expected named imports from " + dep);
      for (const name of keys(binding.slice(1, -1))) {
        assert(modules.get(dep).exports.has(name), "Missing export " + name + " in " + dep + " (required by " + id + ")");
      }
      imports[spec] = dep;
    }
    modules.set(id, { code, imports, exports: exportedNames(code, id) });
    active.delete(id);
  }
  visit("main.js");
  assert.deepEqual([...modules.keys()].sort(), all.filter(f => f.endsWith(".js")).sort(), "Unreachable source");
  const chunks = [
    '"use strict";',
    "(function (hostRequire) {",
    "const loaded = Object.create(null);",
    "function define(id, imports, factory) {",
    "  const local = { exports: {} };",
    "  factory(local, spec => {",
    '    if (!Object.hasOwn(imports, spec)) throw new Error("Undeclared import in " + id);',
    "    return imports[spec] === null ? hostRequire(spec) : loaded[imports[spec]];",
    "  });",
    "  loaded[id] = local.exports;",
    "}",
  ];
  for (const [id, { code, imports }] of modules) {
    chunks.push("define(" + JSON.stringify(id) + ", " + JSON.stringify(imports) + ", function (module, require) {", code, "});");
  }
  chunks.push('module.exports = loaded["main.js"];', "})(require);", "");
  // Obsidian installs just the JS, CSS and manifest. Keep the notices in
  // the entry itself and include them in the build identity below.
  const license = distributionNotice("LICENSE", ["MIT License", "Haota-Chou"], 1);
  const notices = distributionNotice("THIRD_PARTY_NOTICES.md", [
    "Apache License", "END OF TERMS AND CONDITIONS", "Copyright 2026 Google LLC",
    "OpenAI Codex Copyright 2025 OpenAI", "Copyright (c) 2023 LobeHub",
    "Copyright (c) 2016-2022 Florian Dehau", "Copyright (c) 2023-2025 The Ratatui Developers"
  ], 2);
  chunks.push("/*", license, "", notices, "*/", "");
  const js = chunks.join("\n");
  new Script(js, { filename: "main.js" });
  const order = JSON.parse(read("styles/order.json")).map(name => "styles/" + name);
  assert.deepEqual([...order].sort(), all.filter(f => f.endsWith(".css")).sort(), "Incorrect CSS inventory");
  const css = order.map(read).join("\n").replace(/\n/g, "\r\n");
  assert(css.trim().length > 0);
  const marker="__ASTRONOTE_EMBED_BUILD_1__";
  assert.equal(js.split(marker).length,2,"Build metadata must have a single placeholder");
  const hash=x=>createHash("sha256").update(x).digest("hex");
  const artifact=js.replace(marker,[manifest.version,hash(js),hash(css)].join("|"));
  new Script(artifact,{filename:"main.js"});
  return {js:artifact,css};
}

if (require.main === module) {
  const { js, css } = compile();
  for (const [name, content] of [["main.js", js], ["styles.css", css]]) {
    const file = path.join(root, name);
    if (process.argv.includes("--check")) {
      assert(fs.readFileSync(file).equals(Buffer.from(content)), "Stale build: " + name);
    } else {
      fs.writeFileSync(file, content);
    }
  }
}
module.exports = { compile };
