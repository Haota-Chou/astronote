"use strict";

const surfaceActions = ["frames","frame_read","tree","inspect","capture","click","double_click","hover","press","drag","scroll"];
const keys = ["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","PageUp","PageDown","Home","End","Escape","Tab","Shift+Tab","Control+Home","Control+End","Enter","Space"];
const position = {type:"number",minimum:0,maximum:10000000};
const length = {type:"number",exclusiveMinimum:0,maximum:32768};
const delta = {type:"number",minimum:-20000,maximum:20000};
const surfaceFields = {
  frameId:{type:"string",description:"From frames. f0 is the main document."},
  mode:{type:"string",enum:["viewport","full"]},
  key:{type:"string",enum:keys},
  shotId:{type:"string",description:"Latest viewport image token. Points use CSS pixels relative to that viewport."},
  x:position,y:position,toX:position,toY:position,width:length,height:length,dx:delta,dy:delta
};
function surfaceArguments(a,visual,ref) {
  const action = a.action;
  const only = (...names) => Object.keys(a).every(k => k === "action" || names.includes(k));
  const has = k => Object.hasOwn(a,k);
  const valid = (k,min,max) => Number.isFinite(a[k]) && a[k] >= min && a[k] <= max;
  if (has("frameId") && (typeof a.frameId !== "string" || !/^f(?:0|[1-9]\d{0,8})$/.test(a.frameId))) return false;
  if (has("offset") && (!Number.isSafeInteger(a.offset) || !valid("offset",0,100000000))) return false;
  if (has("query") && (typeof a.query !== "string" || !a.query.trim() || a.query.length > 160 || /[\u0000-\u001f]/.test(a.query))) return false;
  if (has("ref") && !ref(a.ref)) return false;
  if (action === "frames") return only();
  if (action === "frame_read") return only("frameId","offset","query","tabId") && has("frameId") &&
    (!has("tabId") || typeof a.tabId === "string" && /^t[1-9]\d{0,8}$/.test(a.tabId));
  if (action === "inspect" || action === "tree") return only("frameId","query","offset");
  const point = valid("x",0,32768) && valid("y",0,32768);
  if (action === "capture") return visual && (
    only("mode","offset") && (!has("mode") || surfaceFields.mode.enum.includes(a.mode)) && (!has("offset") || a.mode === "full") ||
    only("ref") || only("frameId") ||
    only("x","y","width","height") && point && valid("width",1,32768) && valid("height",1,32768));
  if (action === "scroll") {
    const absolute = has("x") || has("y"), change = has("dx") || has("dy");
    return absolute !== change && only("frameId","x","y","dx","dy","ref") &&
      ["x","y"].every(k => !has(k) || valid(k,0,10000000)) && ["dx","dy"].every(k => !has(k) || valid(k,-20000,20000));
  }
  if (action === "press") return only("ref","key") && keys.includes(a.key) && (has("ref") || !["Enter","Space"].includes(a.key));
  if (!["hover","click","double_click","drag"].includes(action)) return false;
  if (action !== "drag" && has("ref")) return only("ref");
  if (!visual || !point || typeof a.shotId !== "string" || !/^s[1-9]\d{0,6}$/.test(a.shotId)) return false;
  return action === "drag" ? only("x","y","shotId","toX","toY") && valid("toX",0,32768) && valid("toY",0,32768) :
    only("x","y","shotId");
}

module.exports = { surfaceActions, surfaceFields, surfaceArguments };
