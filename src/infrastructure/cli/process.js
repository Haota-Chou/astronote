"use strict";

const path = require("path");
const os = require("os");
const fs = require("fs");
const { cliLaunch } = require("./launch.js");
const { spawn } = require("child_process");

function startChild(bin, args, cwd, transport) {
  const env = { ...process.env };
  delete env.ASTRONOTE_WEB_TOKEN;
  transport?.grant(env);
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const extraDirs = [
      path.join(localAppData, "agy", "bin"),
      path.join(os.homedir(), ".kimi-code", "bin"),
      path.join(os.homedir(), ".local", "bin")
    ];
    const sep = ";";
    const curParts = (env.PATH || env.Path || "").split(sep).filter(Boolean);
    for (const d of extraDirs) {
      if (fs.existsSync(d) && !curParts.some((p) => p.toLowerCase() === d.toLowerCase())) {
        curParts.unshift(d);
      }
    }
    env.PATH = curParts.join(sep);
  }
  const launch = cliLaunch(bin, args, env);
  return spawn(launch.bin, launch.args, {
    cwd,
    env,
    shell: false,
    windowsVerbatimArguments: !!launch.windowsVerbatimArguments,
    windowsHide: true
  });
}

function spawnCliCommand(view, bin, args, cwd, stdinText, onStdoutLine, onStderrLine, runCtx = null) {
  return new Promise((resolve, reject) => {
    const transport = runCtx?.browser?.transport;
    const child = startChild(bin, args, cwd, transport);
    if (runCtx) {
      runCtx.child = child;
      // A failed spawn can return a ChildProcess and emit error later.
      if (child.pid > 0) runCtx.markDispatched?.();
      else child.on("spawn", () => runCtx.markDispatched?.());
    } else {
      view.activeChild = child;
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    const current = () => runCtx
      ? runCtx.child === child && !runCtx.userAborted && runCtx.runToken !== -1
      : view.activeChild === child;
    let stdout = "";
    let stderr = "";
    let lineBuf = "";
    let errBuf = "";

    child.stdout.on("data", (chunk) => {
      if (!current()) return;
      const text = chunk;
      stdout += text;
      if (onStdoutLine) {
        lineBuf += text;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() || "";
        for (const l of lines) {
          if (current() && l.trim()) onStdoutLine(transport?.redact?.(l) ?? l);
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      if (!current()) return;
      const text = chunk;
      stderr += text;
      if (onStderrLine) {
        errBuf += text;
        const lines = errBuf.split(/\r?\n/);
        errBuf = lines.pop() || "";
        for (const l of lines) {
          if (current() && l.trim()) onStderrLine(transport?.redact?.(l) ?? l);
        }
      }
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (current() && onStdoutLine && lineBuf.trim()) {
        onStdoutLine(transport?.redact?.(lineBuf) ?? lineBuf);
      }
      if (current() && onStderrLine && errBuf.trim()) {
        onStderrLine(transport?.redact?.(errBuf) ?? errBuf);
      }
      if (runCtx) {
        if (runCtx.child === child) runCtx.child = null;
      } else if (view.activeChild === child) {
        view.activeChild = null;
      }
      resolve({ code, stdout: transport?.redact?.(stdout) ?? stdout, stderr: transport?.redact?.(stderr) ?? stderr });
    });

    if (stdinText !== undefined && child.stdin) {
      child.stdin.on("error", reject);
      child.stdin.write(stdinText, "utf8");
      child.stdin.end();
    }
  });
}

module.exports = { spawnCliCommand, startChild };
