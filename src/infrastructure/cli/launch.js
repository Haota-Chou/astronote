"use strict";

const path = require("path");
const fs = require("fs");
const { tr } = require("../../i18n/index.js");
const os = require("os");

function parseExtensionVersionParts(dirName) {
  const m = /^openai\.chatgpt-(\d+(?:\.\d+)*)/.exec(dirName || "");
  if (!m) return [];
  return m[1].split(".").map((n) => Number.parseInt(n, 10) || 0);
}

function compareDescVersionNames(a, b) {
  const pa = parseExtensionVersionParts(a);
  const pb = parseExtensionVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(b).localeCompare(String(a));
}

// Pass argv directly whenever possible. Only literal, individually quoted
// arguments can go through a Windows batch file.
function cliLaunch(bin, args, env) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(bin)) return { bin, args };
  const npmDir = env.APPDATA && path.join(env.APPDATA, "npm");
  if (npmDir && path.resolve(bin).toLowerCase() === path.join(npmDir, "codex.cmd").toLowerCase()) {
    const entry = path.join(npmDir, "node_modules", "@openai", "codex", "bin", "codex.js");
    const node = [npmDir, ...(env.PATH || "").split(";")].filter(dir => path.isAbsolute(dir))
      .map(dir => path.join(dir, "node.exe")).find(file => fs.existsSync(file) && fs.statSync(file).isFile());
    if (node && fs.existsSync(entry)) return { bin: node, args: [entry, ...args] };
  }
  const values = [bin, ...args].map(String);
  if (values.some(value => /[\p{Cc}"%!&|<>^()]/u.test(value))) {
    throw new Error(tr("Unsafe batch arguments. Choose the CLI executable.", "批处理参数不安全，请选择 CLI 可执行文件。"));
  }
  const command = values.map(value => '"' + value + '"').join(" ");
  return {
    bin: path.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"),
    args: ["/d", "/v:off", "/s", "/c", '"' + command + '"'],
    windowsVerbatimArguments: true
  };
}

function resolveCodexBinary(configuredPath) {
  const custom = (configuredPath || "").trim();
  if (custom) return custom;
  if (process.platform === "win32") {
    // Prefer the standalone CLI the user updates via npm. Run the native binary
    // directly so cmd.exe does not reinterpret paths or quoted TOML values.
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const npmDir = path.join(appData, "npm");
    const npmCmd = path.join(npmDir, "codex.cmd");
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const pkg = `codex-win32-${process.arch}`;
    const npmScope = path.join(npmDir, "node_modules", "@openai");
    const cliDir = path.join(npmScope, "codex");
    for (const root of [path.join(cliDir, "node_modules", "@openai", pkg), path.join(npmScope, pkg), cliDir]) {
      const exe = path.join(root, "vendor", `${arch}-pc-windows-msvc`, "bin", "codex.exe");
      if (fs.existsSync(exe)) return exe;
    }

    const extRoot = path.join(os.homedir(), ".vscode", "extensions");
    try {
      if (fs.existsSync(extRoot)) {
        const candidates = fs
          .readdirSync(extRoot, { withFileTypes: true })
          .filter((ent) => ent.isDirectory() && !ent.name.startsWith(".") && ent.name.startsWith("openai.chatgpt-"))
          .map((ent) => ({
            name: ent.name,
            exePath: path.join(extRoot, ent.name, "bin", "windows-x86_64", "codex.exe")
          }))
          .filter((item) => fs.existsSync(item.exePath))
          .sort((a, b) => compareDescVersionNames(a.name, b.name));
        if (candidates.length > 0) return candidates[0].exePath;
      }
    } catch {
      // Ignore extension scan failures and fall back to npm codex.cmd
    }
    if (fs.existsSync(npmCmd)) return npmCmd;
  }
  return "codex";
}

function resolveAgyBinary(configuredPath) {
  const custom = (configuredPath || "").trim();
  if (custom && (custom !== "agy" || path.isAbsolute(custom))) return custom;
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      path.join(localAppData, "agy", "bin", "agy.exe"),
      path.join(os.homedir(), ".local", "bin", "agy.exe"),
      path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy.exe")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  } else {
    const localBin = path.join(os.homedir(), ".local", "bin", "agy");
    if (fs.existsSync(localBin)) return localBin;
  }
  return custom || "agy";
}

function resolveKimiBinary(configuredPath) {
  const custom = (configuredPath || "").trim();
  if (custom && (custom !== "kimi" || path.isAbsolute(custom))) return custom;
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      path.join(os.homedir(), ".kimi-code", "bin", "kimi.exe"),
      path.join(os.homedir(), ".kimi-code", "kimi.exe"),
      path.join(localAppData, "Programs", "kimi", "kimi.exe"),
      path.join(os.homedir(), ".local", "bin", "kimi.exe"),
      path.join(appData, "npm", "kimi.cmd")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  } else {
    const candidates = [
      path.join(os.homedir(), ".kimi-code", "bin", "kimi"),
      path.join(os.homedir(), ".local", "bin", "kimi")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return custom || "kimi";
}

module.exports = { cliLaunch, resolveAgyBinary, resolveCodexBinary, resolveKimiBinary };
