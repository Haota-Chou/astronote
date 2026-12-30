"use strict";

const { mapAgyCliModelId, mapKimiCliModelId } = require("../arguments.js");
const { resolveAgyBinary, resolveKimiBinary } = require("../../infrastructure/cli/launch.js");
const { unsafeTransmission } = require("../../core/private-text.js");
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
  if (!Array.isArray(list)) return [];
  return list.flatMap(item=>item?.options ? available(item.options) :
    [typeof item==="string" ? item : item?.value ?? item?.modelId ?? item?.id])
    .filter(value=>typeof value==="string" && value.length);
}
function idMatch(values, targets) {
  const key = value => String(value).replace(/[-_ ]/g,"").toLowerCase();
  for (const name of targets) {
    if (values.includes(name)) return name;
    const matches = values.filter(value=>key(value)===key(name));
    const id = matches.length === 1 ? matches[0] : undefined;
    if (id) return id;
  }
}

// Only use modes offered by the authenticated client. Never turn on automatic
// shell approval to obtain editing support. A stale writable session must be
// explicitly put back into a restricted mode before any user input is sent.
async function configure(send, sessionId, session, opts, status = () => {}) {
  let list = session.configOptions || [];
  const get = (...names) => list.find(o=>names.includes(o.id) || names.includes(o.category));
  async function set(item, value, soft = false) {
    if (item.currentValue === value) return true;
    const result = await send("session/set_config_option",{sessionId,configId:item.id,value});
    if (result?.configOptions) {
      list = result.configOptions;
      if (list.find(o=>o.id===item.id)?.currentValue !== value) {
        if (soft) return false;
        throw Error("ACP option not applied: "+item.id);
      }
    }
    return true;
  }
  const model = get("model");
  const current=()=>get("model")?.currentValue || session.models?.currentModelId;
  let selected=current();
  if (opts.model) {
    const values = available(model?.options);
    const id = idMatch(values.length ? values : available(session.models?.availableModels), [opts.model]);
    let applied = !!idMatch([current()].filter(Boolean), [opts.model]);
    if (id && current() !== id) {
      try {
        if (model) applied = await set(model, id, true);
        else {
          const result=await send("session/set_model",{sessionId,modelId:id});
          applied = !result?.currentModelId || result.currentModelId===id;
        }
      } catch (error) {
        // An enum can change between session/new and selection. No second
        // request on auth, transport, cancellation or permission failures.
        if (![-32601,-32602].includes(error.rpcCode)) throw error;
        applied=false;
      }
    }
    selected=applied && id ? id : current();
    if (!applied) {
      const value=current();
      const name=typeof value==="string" && !unsafeTransmission(value) && /^[a-z\d./:_ -]{1,100}$/i.test(value) ? value : tr("current","当前模型");
      status(tr("The saved model is unavailable. Using the CLI selection ({0}).","保存的模型不在可选列表中，沿用 CLI 当前模型（{0}）。", name));
    }
  }
  const display=typeof selected==="string" && !unsafeTransmission(selected) && /^[a-z\d./:_ -]{1,100}$/i.test(selected) ?
    selected:tr("current","当前模型");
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
    return display;
  }
  if (mode) await set(mode,id);
  else if (legacy.currentModeId!==id) await send("session/set_mode",{sessionId,modeId:id});
  return display;
}

module.exports = { initialize, nativeOptions, configure, restricted };
