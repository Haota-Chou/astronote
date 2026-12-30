"use strict";

const { createHash } = require("crypto");
const { actionTools } = require("../../core/action-channel.js");
const { startBrowserTransport } = require("./browser-mcp.js");

// One warm, idle client per sidebar. Running tasks never share a process.
// Stop, loss of a grant, a different account/workspace/policy, or expiry
// destroys the old client. There is no retry after a prompt has been written.
const idle = new WeakMap();
const idleMs = 5 * 60 * 1000;

function retireClient(view) {
  const old = idle.get(view);
  idle.delete(view);
  old?.close();
}

function retireIfChanged(view,conv) {
  const old=idle.get(view);
  if (old && (old.conv!==conv || old.id!==conv?.sessionId || old.policy!==policyKey(view))) retireClient(view);
}

function policyKey(view) {
  const s=view.plugin.settings;
  return JSON.stringify([s.activeVendor,s.permissionMode,s.activeWorkspace,s.autoBrowseWeb,s.enhancedActions,s.includeActiveNote]);
}

function clientScope(run, identity) {
  const { browser, context } = run;
  const { permissionMode, workspacePath, cfg, profile } = context;
  const parts = [run.vendorId,workspacePath,permissionMode,cfg.cliPath,profile?.modelId,
    profile?.effectiveModelId,profile?.effectiveEffort,profile?.fastMode,profile?.fastTierId,
    identity,!!browser,!!browser?.localOnly,!!browser?.enhanced,!!browser?.visual,actionTools(browser)];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// The identity authenticates one child only. Every request captures a separate
// per-turn lease *before* its body is read. Late bodies, idle calls and prior
// callbacks have no access to a replacement lease. Never pool manual pages,
// one-off attachments, prebound channels, or isolated prompts.
function takeClient(view, conv, run, scope) {
  const browser = run.browser;
  const reusable = !!view.nativeSessions && !run.contextFree && !browser?.manual &&
    !browser?.attachmentTool && !browser?.transport && !browser?.attachmentOnly;
  const old = idle.get(view);
  if (old && !old.closed && reusable && old.conv === conv && old.id && old.id === conv.sessionId &&
      old.scope === scope && old.policy===policyKey(view) && old.child?.exitCode === null && !old.child.killed) {
    clearTimeout(old.timer);
    idle.delete(view);
    old.reused = true;
    return old;
  }
  retireClient(view);
  const ctrl = new AbortController();
  const client = {
    conv, scope, reusable, policy:policyKey(view), signal:ctrl.signal, reused:false,
    async attach(browser) {
      if (!browser) return;
      if (!browser.current() || this.signal.aborted || this.lease) throw Error("Inactive tool grant.");
      this.lease = browser;
      if (browser.transport) return browser.transport;
      if (!this.channel) {
        this.channel = await startBrowserTransport(browser, {
          signal:ctrl.signal, current:()=>this.lease, enabled:()=>!!this.prompting
        });
      }
      if (this.signal.aborted || !browser.current()) throw Error("Inactive tool grant.");
      // A completed turn may close only its own lease, never its successor.
      browser.transport = {close:()=>{ if (this.lease===browser) this.detach(); }};
      return this.channel;
    },
    detach() {
      this.lease = null;
      this.prompting = false;
      this.channel?.disconnect?.();
    },
    close() {
      if (this.closed) return;
      this.closed = true;
      clearTimeout(this.timer);
      if (idle.get(view)===this) idle.delete(view);
      this.detach();
      ctrl.abort();
      this.rpc?.close();
    },
    release(ok) {
      this.detach();
      this.turn = null;
      if (!ok || !this.reusable || this.closed || view._closed || !conv.sessionId || this.id!==conv.sessionId ||
          this.child?.exitCode!==null || this.child.killed || this.policy!==policyKey(view)) return this.close();
      retireClient(view);
      idle.set(view,this);
      this.timer = setTimeout(()=>this.close(),idleMs);
      this.timer.unref?.();
    }
  };
  return client;
}

module.exports = { takeClient, clientScope, retireClient, retireIfChanged };
