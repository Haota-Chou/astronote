"use strict";

const { mediaBlocks,pictureLabel } = require("../../core/media-blocks.js");

const http = require("http");
const { randomBytes, timingSafeEqual } = require("crypto");
const { fitMcpResult } = require("./result-size.js");
const { actionTools, callActionTool } = require("../../core/action-channel.js");

// A stateless Streamable HTTP endpoint for one native child, bound only while
// its turn owns the grant. No global config file, cookie or URL token.
const protocols = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const tokenEnv = "ASTRONOTE_WEB_TOKEN";
const service = "astronote_web";
// A confirmed media call may capture a live segment and then wait
// for transcription. Only a valid, fully received RPC gets this window.
const enhancedSeconds = 420;

function authorized(value, token) {
  const left = Buffer.from(value || ""), right = Buffer.from("Bearer " + token);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function dispatch(browser, method, params) {
  switch (method) {
    case "initialize": return {
      protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
      capabilities: { tools: {} },
      serverInfo: { name: service, version: "1.0.0" }
    };
    case "ping": return {};
    case "tools/list": {
      const tools=actionTools(browser);
      browser.observeTools?.(tools);
      return {tools};
    }
    case "resources/list": return { resources: [] };
    case "resources/templates/list": return { resourceTemplates: [] };
    case "prompts/list": return { prompts: [] };
    case "tools/call": {
      if (browser.negotiating) return {isError:true,content:[{type:"text",text:"No active prompt."}]};
      const raw=await callActionTool(browser,params?.name,params?.arguments,
        value => fitMcpResult(value,browser.transport?.outputBytes,params?.name,params?.arguments));
      const {body:result,pictures}=mediaBlocks(raw);
      const content = [{type:"text",text:JSON.stringify(result)}];
      for (const [i,image] of pictures.entries()) {
        const label=pictureLabel(result,i);
        if (label) content.push({type:"text",text:label});
        content.push({type:"image",data:image.data,mimeType:image.mimeType});
      }
      return {content,isError:!!result.error};
    }
    default: return null;
  }
}

async function processRequest(browser, req, res, lease) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > (browser.enhanced ? 262144 : 16384)) return res.writeHead(413).end();
    chunks.push(chunk);
  }
  let message;
  try { message = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch (_) { return res.writeHead(400).end(); }
  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") return res.writeHead(400).end();
  const { id, method, params } = message;
  if (id === undefined && method.startsWith("notifications/")) return res.writeHead(202).end();
  if (typeof id !== "string" && !Number.isSafeInteger(id)) return res.writeHead(400).end();
  if (browser.enhanced && method==="tools/call") res.setTimeout((enhancedSeconds+5)*1000);
  if (lease && (lease.current() !== browser || !browser.current() ||
      method === "tools/call" && !lease.enabled())) return res.writeHead(403).end();
  const result = await dispatch(browser, method, params);
  if (res.destroyed) return;
  const reply = result === null ? { error: { code: -32601, message: "Method not found" } } : { result };
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
}

function startBrowserTransport(initial, lease) {
  const signal = lease?.signal || initial.signal;
  const enhanced = initial.enhanced;
  const current = lease ? lease.current : () => initial;
  return new Promise((resolve, reject) => {
    const token = randomBytes(32).toString("hex");
    const sockets = new Set();
    let host = "", closed = false;
    const server = http.createServer({ maxHeaderSize: 8192 }, (req, res) => {
      if (closed || !host || req.headers.host !== host || req.headers.origin !== undefined ||
          req.headers["sec-fetch-site"] !== undefined || req.url !== "/mcp") return res.writeHead(403).end();
      if (!authorized(req.headers.authorization, token)) return res.writeHead(401).end();
      if (req.method !== "POST") return res.writeHead(405, { Allow: "POST" }).end();
      if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return res.writeHead(415).end();
      if (Number(req.headers["content-length"]) > (enhanced ? 262144 : 16384)) return res.writeHead(413).end();
      const browser = current();
      if (!browser || lease && !browser.current()) return res.writeHead(403).end();
      processRequest(browser, req, res, lease).catch(() => {
        if (!res.destroyed && !res.headersSent) res.writeHead(400).end();
      });
    });
    function close() {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", close);
      server.close();
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      reject(new Error("Browser channel unavailable"));
    }
    server.on("connection", socket => {
      if (closed || sockets.size >= 8) return socket.destroy();
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    server.on("error", close);
    server.requestTimeout = 10000;
    server.headersTimeout = 6000;
    server.setTimeout(enhanced ? 140000 : 23000);
    if (signal.aborted) return close();
    signal.addEventListener("abort", close, { once: true });
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
      if (closed) { server.close(); return; }
      host = "127.0.0.1:" + server.address().port;
      const url = "http://" + host + "/mcp";
      const grants = () => actionTools(current()).map(t => t.name + '={approval_mode="approve"}').join(",");
      if (lease) initial = null;
      resolve({
        url, close,
        disconnect() { for (const socket of sockets) socket.destroy(); sockets.clear(); },
      // These descriptors are only handed to the requested local child.
      // ACP takes the secret in a private stdin frame, never in argv.
      acp() {
        if (closed) throw Error("Browser channel closed.");
        return [{name:service,type:"http",url,headers:[{name:"Authorization",value:"Bearer "+token}]}];
      },
      claude() {
        if (closed) throw Error("Browser channel closed.");
        const headers = {Authorization:"Bearer ${"+tokenEnv+"}"};
        const config = JSON.stringify({mcpServers:{[service]:{type:"http",url,headers}}});
        const tools = actionTools(current()).map(t => "mcp__"+service+"__"+t.name);
        return {config,tools};
      },
      redact(value) { return String(value).replaceAll(token,"[redacted]"); },
        // exec has no interactive approvals. The sidebar's affirmative grant
        // covers only the tools exposed for this turn, on this ephemeral server.
        get config() { return 'mcp_servers.' + service + '={url="' + url + '",bearer_token_env_var="' + tokenEnv +
          '",enabled=true,startup_timeout_sec=5,tool_timeout_sec=' + (enhanced ? enhancedSeconds : 20) + ',tools={' + grants() + '}}'; },
        grant(env) { if (!closed) env[tokenEnv] = token; }
      });
    });
  });
}

module.exports = { startBrowserTransport };
