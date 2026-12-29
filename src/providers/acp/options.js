"use strict";

const { mapAgyCliModelId, mapKimiCliModelId } = require("../arguments.js");
const { resolveAgyBinary, resolveKimiBinary } = require("../../infrastructure/cli/launch.js");
const { tr } = require("../../i18n/index.js");

const restricted = mode => mode === "read-only" || mode === "workspace-ask";
const initialize = {
  protocolVersion:1, clientInfo:{name:"astronote",version:"1.0.0"},
  clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false,elicitation:{form:{}}}
};

function nativeOptions(vendor,{cfg,profile,permissionMode}) {
  const plan = restricted(permissionMode);
  const effort = profile?.effectiveEffort;
  const model = profile?.effectiveModelId || profile?.modelId || cfg.model || "";
  if (vendor==="antigravity") return {
    bin:resolveAgyBinary(cfg.cliPath), args:["acp","--stdio",...(plan ? ["--sandbox"] : [])],
    model:cfg.model ? mapAgyCliModelId(profile?.modelId || cfg.model) : "",
    effort:effort === "minimal" ? "low" : effort, plan
  };
  if (vendor==="kimi") return {
    bin:resolveKimiBinary(cfg.cliPath), args:["acp"],
    model:cfg.model ? mapKimiCliModelId(model) : "", effort, plan
  };
  throw Error("Unsupported ACP client.");
}

function available(list) {
  return (list || []).flatMap(item=>item.options ? available(item.options) : [item.value ?? item.id]);
}
function idMatch(values, targets) {
  const key = value => String(value).replace(/[-_ ]/g,"").toLowerCase();
  for (const name of targets) {
    const id = values.find(value=>key(value)===key(name));
    if (id) return id;
  }
}

// Only use modes offered by the authenticated client. Never turn on automatic
// shell approval to obtain editing support. A stale writable session must be
// explicitly put back into a restricted mode before any user input is sent.
async function configure(send, sessionId, session, opts) {
  let list = session.configOptions || [];
  const get = (...names) => list.find(o=>names.includes(o.id) || names.includes(o.category));
  async function set(item, value) {
    if (item.currentValue === value) return;
    const result = await send("session/set_config_option",{sessionId,configId:item.id,value});
    if (result?.configOptions) {
      list = result.configOptions;
      if (list.find(o=>o.id===item.id)?.currentValue !== value) throw Error("ACP option not applied: "+item.id);
    }
  }
  const model = get("model");
  if (opts.model) {
    const id = opts.model;
    if (model) await set(model,id);
    else if (session.models?.currentModelId !== id) {
      await send("session/set_model",{sessionId,modelId:id});
    }
  }
  const level = get("thought_level","thinking","effort","reasoning_effort");
  if (level && opts.effort && opts.effort !== "default") {
    const value = idMatch(available(level.options),[opts.effort]);
    if (value) await set(level,value);
  }
  const mode = get("mode"), legacy = session.modes;
  const values = available(mode?.options || legacy?.availableModes);
  const choices = opts.plan ? ["plan","read-only"] : ["accept-edits","default","ask","manual","normal","agent"];
  const id = idMatch(values,choices);
  if (!id) {
    if (opts.plan || mode || legacy) throw Error(tr("The CLI did not offer the requested permission mode.", "该 CLI 没有提供所需的权限模式。"));
    return;
  }
  if (mode) await set(mode,id);
  else if (legacy.currentModeId!==id) await send("session/set_mode",{sessionId,modeId:id});
}

module.exports = { initialize, nativeOptions, configure, restricted };
