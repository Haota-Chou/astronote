"use strict";

const { directVisitRequest } = require("./web-request.js");

const official = new Map([
  ["b站","https://www.bilibili.com/"],["哔哩哔哩","https://www.bilibili.com/"],["bilibili","https://www.bilibili.com/"],
  ["知乎","https://www.zhihu.com/"],["zhihu","https://www.zhihu.com/"],["github","https://github.com/"]
]);

// This shortcut is for a *whole*, unambiguous user command only. All other
// public addresses still work through visit, including sites outside this map.
function knownSite(prompt) {
  if (typeof prompt !== "string" || prompt.length > 2200 || /[\r\n]/.test(prompt)) return "";
  const m = /^(?:请|請|帮我|麻烦|please\s+)?\s*(?:在\s*(?:Obsidian|内置浏览器)\s*(?:里[面]?|内|中)?\s*)?(?:打开|打開|访问|进入|前往|去|(?:open|visit|go to)\s+)\s*(.+?)(?:\s+in\s+Obsidian)?[。.!！]?\s*$/i.exec(prompt.trim());
  if (!m) return "";
  const target = m[1].trim();
  // A URL parser alone accepts a trailing Chinese instruction as path text.
  // Never reinterpret an address rejected by the full prompt parser.
  if (/^https?:\/\//i.test(target)) return directVisitRequest("open "+target)===target ? target : "";
  return official.get(target.replace(/\s+/g,"").replace(/(?:官方网站|官网|网页版|主页|首页)$/,"").toLowerCase()) || "";
}

// Keep the real URL only in memory. Return useful page coordinates without
// exporting session fragments, opaque path components or signed parameters.
function publicLocation(raw) {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return "";
    const parts = u.pathname.split("/");
    let hide = false;
    u.pathname = parts.map(part => {
      const v = decodeURIComponent(part);
      const sensitive = hide || /@|[=?&;]|^[\w-]{32,}|eyJ[\w.-]+|(?:^|[-_])(?:bearer|password|token|signature|secret)[-_.:]/i.test(v);
      hide = /^(?:session|access|token|reset|invite|signed|oauth2?|secret|auth|key|password)$/i.test(v);
      return sensitive ? "~" : part;
    }).join("/");
    const keep = new URLSearchParams();
    for (const [k,v] of u.searchParams) {
      if (/^(?:p|page|slide|chapter|section|lesson|unit|courseId|lessonId|chapterId|t|part|id|bvid|aid|v|vid)$/i.test(k) &&
          /^(?:\d{1,14}|BV[0-9a-zA-Z]{10}|[0-9a-zA-Z_-]{1,12})$/.test(v)) keep.append(k,v);
    }
    u.search = keep.toString();
    u.hash = /^#(?:page=\d+|t=[\d.]+|\d+)$/.test(u.hash) ? u.hash : "";
    return u.href;
  } catch (_) { return ""; }
}

// Our timestamp links change the playback position, not the resource.
// Keep Bilibili's part number, and keep unknown site-specific query fields
// already allowed by publicLocation. This key never authorizes navigation.
function mediaLocation(raw) {
  const address=publicLocation(raw);
  if (!address) return "";
  const u=new URL(address);
  u.hash="";
  const times=u.searchParams.getAll("t");
  if (/(^|\.)bilibili\.com$/i.test(u.hostname) && times.length===1 && /^\d+$/.test(times[0])) u.searchParams.delete("t");
  return u.href;
}

const faults = {
  stopped:"Stopped by the user. End this task.",
  disabled:"Viewer access disabled or revoked. Stop this operation.",
  changed_tab:"The foreground changed. Use status or tabs to locate the bound tab. No action was sent.",
  unexpected_navigation:"The destination changed during navigation. No content from the unexpected page was returned. Verify the destination with the user before continuing.",
  disconnected:"The bound viewer was closed or disconnected. Check tabs before continuing.",
  loading:"Page still loading. Wait briefly or use status.",
  network_timeout:"Navigation timed out. Check status before retrying a read.",
  stale_element:"Page or target changed. Obtain fresh references or a new image.",
  denied:"Permission declined. Do not repeat this operation.",
  submitted:"Submission already attempted. Verify the outcome without resubmitting.",
  login_required:"Sign-in required. Wait for the user.",
  captcha:"User verification required. Stop at the challenge.",
  protected:"Protected region. Continue with other accessible content.",
  restricted:"Site or browser permission prevents this operation.",
  unavailable:"This operation is unavailable for the current page."
};
function problem(code) {
  return {error:faults[code] || faults.unavailable,code,retryable:["loading","network_timeout","stale_element"].includes(code)};
}

const navActions = ["status","bind","new_tab","switch_tab","close_tab","navigate","forward","reload","wait"];
const navFields = {
  tabId:{type:"string",description:"Stable Web viewer tab returned by tabs or status."},
  timeout:{type:"integer",minimum:100,maximum:30000,description:"Maximum wait in milliseconds."},
  until:{type:"string",enum:["load","text","control","navigation"]}
};
function navArguments(a,visit) {
  const hasTab = Object.hasOwn(a,"tabId");
  if (hasTab && (typeof a.tabId !== "string" || !/^t[1-9]\d{0,8}$/.test(a.tabId))) return false;
  function only(...fields) { return Object.keys(a).every(k => k === "action" || fields.includes(k)); }
  function match() { return typeof a.query === "string" && !!a.query.trim() && a.query.length <= 160 && !/[\u0000-\u001f]/.test(a.query); }
  switch (a.action) {
    case "status": return only("tabId");
    case "switch_tab": case "bind": case "close_tab": return hasTab && only("tabId");
    case "new_tab": return only("url") && visit(a.url);
    case "navigate": return only("tabId","url") && visit(a.url);
    case "read": return hasTab && only("tabId","query") && (!("query" in a) || match());
    case "reload": case "forward": case "back": return only("tabId");
    case "wait": return only("until","query","timeout","tabId") && (!("query" in a) || match()) &&
      (!("until" in a) || navFields.until.enum.includes(a.until)) && (!["control","text"].includes(a.until) || match()) &&
      (!("timeout" in a) || Number.isInteger(a.timeout) && a.timeout >= 100 && a.timeout <= 30000);
    default: return false;
  }
}

module.exports = { knownSite, publicLocation, mediaLocation, problem, navActions, navFields, navArguments };
