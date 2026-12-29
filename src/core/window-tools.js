"use strict";

const { surfaceFields } = require("./surface.js");

const states = ["get_window_state","get_active_view","wait_for_change"];
const operations = ["switch_view","split","scroll","keyboard_press","mouse_click","mouse_double_click","mouse_hover"];
const keys = ["PageUp","PageDown","ArrowUp","ArrowDown","Home","End","Control+Home","Control+End","Escape"];
const windows = ["view","window","browser"];

function windowTool(write,visual,browser = true) {
  const scopes = browser ? windows : ["view","window"];
  const {x,y,width,height,toX,toY,dy,dx} = surfaceFields;
  return {name:"obsidian_computer",description:"Only the authorized Obsidian workspace. get_window_state returns tabs, layout, controls, note position and margin overlaps. get_active_view for focus. Use switch_view(viewId), split(direction), scroll(dy), keyboard_press(key) or mouse_click(ref). " +
    (visual ? "screenshot(scope " + scopes.join("/") + ", viewId?, x/y/width/height?) returns masked pixels. Use one fresh viewport shotId and window CSS coordinates or a fresh ref. mouse_drag selects editor text. " : "") +
    (write ? "keyboard_type(ref,text) edits a named active editor via vault permissions. " : "") +
    (browser ? "Browser images use web viewport coordinates. Web controls and forms go through obsidian_browser with the same approvals. " : "No web controls or browser pixels. ") +
    "wait_for_change(version) verifies transitions. No desktop control, terminal, credentials or self-approval.",
    inputSchema:{type:"object",required:["action"],additionalProperties:false,properties:{
      action:{type:"string",enum:[...states,...operations,...(visual ? ["screenshot","mouse_drag"] : []),...(write ? ["keyboard_type"] : [])]},
      viewId:{type:"string"},ref:{type:"string"},key:{type:"string",enum:keys},direction:{type:"string",enum:["vertical","horizontal"]},
      version:{type:"string"},timeout:{type:"integer",minimum:100,maximum:15000},dy,dx,
      ...(write ? {text:{type:"string",maxLength:8000}} : {}),
      ...(visual ? {x,y,width,height,toX,toY,shotId:{type:"string"},scope:{type:"string",enum:scopes}} : {})
    }}};
}

function validWindowAction(a,write,visual) {
  if (!a || typeof a !== "object" || Array.isArray(a) || !Object.hasOwn(a,"action")) return false;
  const only = (...fields) => Object.keys(a).every(k => k === "action" || fields.includes(k));
  const id = (v,re) => typeof v === "string" && re.test(v);
  if ("viewId" in a && !id(a.viewId,/^o[1-9]\d{0,7}$/) || "ref" in a && !id(a.ref,/^(?:ui|a)[1-9]\d{0,6}-[1-9]\d{0,4}$/)) return false;
  const bounded = (v,min = 0,max = 32768) => Number.isFinite(v) && v >= min && v <= max;
  const point = bounded(a.x) && bounded(a.y);
  if (a.action === "get_window_state" || a.action === "get_active_view") return only();
  if (a.action === "switch_view") return !!a.viewId && only("viewId");
  if (a.action === "split") return only("direction") && ["vertical","horizontal"].includes(a.direction);
  if (a.action === "wait_for_change") return only("timeout","version") && id(a.version,/^r[1-9]\d{0,8}$/) &&
    (!("timeout" in a) || Number.isInteger(a.timeout) && bounded(a.timeout,100,15000));
  if (a.action === "scroll") return only("dy","dx","viewId") && !!(a.dx || a.dy) &&
    ["dx","dy"].every(k => !(k in a) || bounded(a[k],-20000,20000));
  if (a.action === "keyboard_press") return only("key") && keys.includes(a.key);
  if (a.action === "keyboard_type") return write && only("ref","text") && !!a.ref && typeof a.text === "string" &&
    !!a.text.trim() && a.text.length <= 8000 && !/[\u0000\u202a-\u202e\u2066-\u2069]|(?:bearer|api.?key|token|secret|password|密码|验证码|密钥)\s*[:=： ]\s*\S{3,}/i.test(a.text);
  if (a.action === "screenshot") return visual && (!("scope" in a) || windows.includes(a.scope)) &&
    (!a.viewId || a.scope !== "window") && (only("scope","viewId") ||
      only("scope","viewId","x","y","width","height") && point && bounded(a.width,1) && bounded(a.height,1));
  if (!["mouse_click","mouse_hover","mouse_double_click","mouse_drag"].includes(a.action)) return false;
  if (a.ref && a.action !== "mouse_drag") return only("ref");
  if (!visual || !point || !id(a.shotId,/^(?:o[1-9]\d{0,7}-)?s[1-9]\d{0,7}$/)) return false;
  return a.action === "mouse_drag" ? only("shotId","x","y","toX","toY") && bounded(a.toX) && bounded(a.toY) :
    only("shotId","x","y");
}

function intersect(a,b) {
  const x = Math.max(a.x,b.x), y = Math.max(a.y,b.y);
  const width = Math.min(a.x+a.width,b.x+b.width)-x, height = Math.min(a.y+a.height,b.y+b.height)-y;
  return width > 0 && height > 0 ? {x,y,width,height} : null;
}

function overlapReport(rects,visible) {
  const overlaps = [], clipped = [];
  for (const [i,a] of rects.entries()) {
    const seen = intersect(a,visible);
    if (!seen || seen.width < a.width-1 || seen.height < a.height-1) clipped.push(i+1);
    for (let k=0;k<i;k++) {
      const collision = intersect(a,rects[k]);
      if (collision?.width > 1 && collision.height > 1) overlaps.push({first:k+1,second:i+1,...collision,width:Math.round(collision.width*100)/100,height:Math.round(collision.height*100)/100});
    }
  }
  return {boxes:rects,overlaps,clipped};
}

module.exports = { windowTool, validWindowAction, intersect, overlapReport };
