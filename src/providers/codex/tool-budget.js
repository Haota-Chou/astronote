"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

// Only an exec turn exposing the local MCP bridge needs a larger default.
// Its largest regular batch is 48000 UTF-16 units plus paths and metadata.
// Never edit a configuration or supersede an explicit/ambiguous budget.
const normal = 49152;
const fallback = { bytes: 10240 };
function policyFor(raw) {
  const keys = raw.split(/\r?\n/).filter(line=>!line.trimStart().startsWith("#") && line.includes("tool_output_token_limit"));
  if (!keys.length) return { bytes: normal * 4 - 2048, config: "tool_output_token_limit="+normal };
  if (keys.length !== 1) return fallback;
  const match = keys[0].match(/^\s*(?:tool_output_token_limit|"tool_output_token_limit"|'tool_output_token_limit')\s*=\s*(\d[\d_]*)\s*(?:#.*)?$/);
  if (!match) return fallback;
  const tokens = Number(match[1].replace(/_/g,""));
  return Number.isSafeInteger(tokens) ? { bytes: Math.max(128,Math.min(tokens,normal)*4-768) } : fallback;
}

function toolBudget(cwd, home=process.env.CODEX_HOME || path.join(os.homedir(),".codex")) {
  try {
    if (!cwd || /^[\\/]{2}/.test(cwd)) return fallback;
    if (!path.isAbsolute(home) || /^[\\/]{2}/.test(home) || !path.isAbsolute(cwd)) return fallback;
    // Respect managed and project layers. Do not parse workspace files,
    // follow symlinks or extract environment, provider or account values.
    const managed = process.platform==="win32" ? path.join(process.env.ProgramData || "C:\\ProgramData","OpenAI","Codex") : "/etc/codex";
    for (const name of ["config.toml","managed_config.toml","requirements.toml"]) {
      if (fs.existsSync(path.join(managed,name))) return fallback;
    }
    const config=path.resolve(home,"config.toml");
    for (let folder=path.resolve(cwd);;) {
      const local=path.join(folder,".codex","config.toml");
      if (local!==config && fs.existsSync(local)) return fallback;
      const parent=path.dirname(folder);
      if (parent===folder) break;
      folder=parent;
    }
    if (!fs.existsSync(config)) return policyFor("");
    const stat=fs.lstatSync(config);
    if (!stat.isFile() || stat.size>1024*1024 || fs.realpathSync.native(config)!==config) return fallback;
    return policyFor(fs.readFileSync(config,"utf8"));
  } catch (_) { return fallback; }
}

module.exports = { policyFor, toolBudget };
