"use strict";

const { startBrowserTransport } = require("./browser-mcp.js");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { randomBytes } = require("crypto");

// Bind after the attachment tool is registered. Cancellation during bind
// closes the listener; never run a second client after a denied request.
async function toolTransport(hooks) {
  const browser = hooks.runCtx.browser;
  if (!browser) return;
  if (!hooks.isCurrent() || !browser.current()) throw Error(browser.stopped());
  browser.transport ||= await startBrowserTransport(browser);
  if (!hooks.isCurrent() || !browser.current()) {
    browser.transport.close();
    throw Error(browser.stopped());
  }
  return browser.transport;
}

function claudeMcpArgs(bin, channel, args) {
  if (!channel) return;
  const {config, tools} = channel.claude();
  if (!tools.length) throw Error("No authorized tools.");
  // .cmd launchers cannot safely quote a JSON argument. Even this short-lived
  // file contains a variable reference only, never the bearer credential.
  let file;
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(bin)) {
    file = path.join(os.tmpdir(),"astronote-mcp-"+randomBytes(16).toString("hex")+".json");
    fs.writeFileSync(file,config,{flag:"wx",mode:0o600});
  }
  args.push("--mcp-config",file || config,"--allowedTools",...tools);
  return () => {
    if (file) { try { fs.unlinkSync(file); } catch (_) { /* No credentials in this config. */ } }
  };
}

function claudeInput(args, text, images) {
  if (!images.length) return text;
  args.push("--input-format","stream-json");
  const content = [{type:"text",text},...images.map(({mimeType,data})=>({
    type:"image",source:{type:"base64",media_type:mimeType,data}
  }))];
  return JSON.stringify({type:"user",message:{role:"user",content}})+"\n";
}

module.exports = { toolTransport, claudeMcpArgs, claudeInput };
