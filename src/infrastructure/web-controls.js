"use strict";

const { guardedRead, currentPage, samePage } = require("./web-viewer.js");
const { sensitive } = require("../core/web-browse.js");
const { runGuest } = require("./viewer-guest.js");

// Fixed code inside the current Web viewer. No model selectors, JS, arbitrary
// event sequences, field values from the page, cookies or browser history.
function guestControls(tree,command,consequential) {
  if (tree.error) return {code:tree.error};
  if (!document.body || document.readyState === "loading" || location.href !== command.url) return null;
  const clean = tree.clean;
  const visible = el => el.getClientRects().length && !el.closest("[hidden],[inert],[aria-hidden=true],details:not([open]) > :not(summary)") &&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  const privateText = /(?:pass(?:word|code|wd)|\b(?:pass|pin|otp)\b|token|secret|security.?code|credit.?card|cvv|cvc|card.?number|cc-|payment|one-time|authenticat|verification.?code|wallet|pin.?code|密码|口令|密钥|验证码|银行卡|身份证|支付|转账|助记词|登录|登入|注册|付款|结算|购买)/i;
  const protectedField = el => ["password","file"].includes(el.type) ||
    privateText.test([el.autocomplete,el.name,el.id,el.placeholder,el.getAttribute("aria-label")].join(" "));
  if (command.frameId && !tree.frame(command.frameId)) return {code:"restricted"};
  // The weak identities distinguish even a visually identical replacement
  // control. Only a revision number is recorded on edits, never their text.
  const key = Symbol.for("astronote.viewer.identities");
  if (!document[key]) {
    const ids = new WeakMap();
    let last = 0, revision = 0;
    const identify = el => {
      if (!el) return 0;
      if (!ids.has(el)) ids.set(el,++last);
      return ids.get(el);
    };
    for (const event of ["input","change","reset"]) document.addEventListener(event,() => revision++,true);
    Object.defineProperty(document,key,{value:Object.freeze({identify,revision:() => revision})});
  }
  const {identify,revision} = document[key];
  const controls = [], rows = [];
  const query = "button,[role=button],[role=tab],[role=switch],[role=menuitem],[role=checkbox],[role=radio],[aria-expanded],a[href],details > summary,input:not([type=hidden]),textarea,select";
  let scanned = 0;
  for (const {el,f} of tree.entries) {
    if (!el.matches(query) || command.frameId && f.id !== command.frameId) continue;
    if (++scanned > 4500) break;
    const anchor = el.matches("a[href]");
    if (anchor && (el.hasAttribute("ping") || el.hasAttribute("download") || !/^https?:$/.test(el.protocol))) continue;
    if (!anchor && el.closest("a[href]") || el.closest("[inert],[aria-disabled=true],[contenteditable=true]") || el.matches(":disabled,[readonly],[disabled]") || !visible(el)) continue;
    const form = el.form, type = el.type, role = el.getAttribute("role");
    if (tree.privateNode(el.parentElement) || tree.aggregatesPrivate(el) || el.closest("[data-sensitive],[data-private]")) continue;
    const field = el.matches("input,textarea,select");
    if (field && !["text","search","textarea","url","email","tel","number","date","checkbox","radio","button","submit","select-one"].includes(type)) continue;
    if (el.matches("[formtarget]:not([formtarget='_self']),button[type=reset]") || protectedField(el)) continue;
    if (form && (form.target && form.target !== "_self" || form.querySelector("input[type=password],input[type=file],input[autocomplete=one-time-code]"))) continue;
    let destination = "", risky = false;
    if (form && Array.from(form.elements).some(f => !f.matches("[type=hidden]") && protectedField(f))) continue;
    if (form) {
      const url = new URL(el.hasAttribute("formaction") ? el.formAction : form.action || location.href,location.href);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || privateText.test(url.pathname)) continue;
      destination = url.origin;
      try { risky = consequential.test(decodeURIComponent(url.pathname + url.search)); }
      catch (_) { risky = true; }
    }
    const labels = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map(k => el.getRootNode().getElementById?.(k)).filter(Boolean);
    if (labels.some(x => tree.privateNode(x) || tree.aggregatesPrivate(x)) || tree.aggregatesPrivate(el.labels?.[0])) continue;
    const labelled = labels.map(x => x.innerText || "").join(" ").trim();
    const searchBox = type === "search" || type === "text" && /(?:^|-|_)(?:search|keyword)(?:[-_ ]|$)/i.test(el.className+" "+el.id);
    const label = clean(el.getAttribute("aria-label") || labelled || el.labels?.[0]?.innerText ||
      (field ? el.placeholder || el.title || el.name : el.innerText || el.title || el.querySelector("img[alt]")?.alt) || (searchBox && "Search") || el.id);
    if (!label || privateText.test(label) || /[?&]\w+=|:\/\//.test(label)) continue;
    const search = searchBox || (type === "text" &&
      (/^(?:q|s|search|keyword|query)$/i.test(el.name) || /搜索|检索|查找|\bsearch\b/i.test(label) || role === "searchbox"));
    const kind = anchor ? "link" : search ? "search" : type === "select-one" ? "select" : ["checkbox","radio"].includes(type) ? type :
      field && !["button","submit"].includes(type) ? "field" : type === "submit" && form ? "submit" :
      el.matches("details > summary") ? "details" : role === "tab" ? "tab" : role === "checkbox" || role === "radio" ? role : "button";
    const options = kind === "select" ? Array.from(el.options).slice(0,80).filter(o => !o.matches(":disabled,[hidden]") && !tree.aggregatesPrivate(o)).map(o => clean(o.textContent)) : undefined;
    const fields = form && Array.from(form.elements);
    const simpleSearch = kind === "search" && !risky && form && destination === location.origin && form.method.toLowerCase() === "get" &&
      fields.every(f => f === el || f.disabled || f.type === "submit" || f.type === "button");
    const signature = JSON.stringify([f.id,anchor && el.href,identify(el),el.id,el.name,role,type,label,kind,el.checked,el.getAttribute("aria-pressed"),
      el.getAttribute("aria-expanded"),el.getAttribute("aria-selected"),options,identify(form),form?.method,form?.action,
      form?.target,el.getAttribute("formaction"),el.getAttribute("formmethod"),el.getAttribute("formtarget"),
      fields?.map(f => [identify(f),f.name,f.type,f.disabled]),revision()]);
    // Leave form action paths, query strings and the signature itself inside
    // the guest. Use a new number for each target configuration.
    if (signature.length > 30000) continue;
    const identityKey = Symbol.for("astronote.viewer.state");
    if (!el[identityKey] || el[identityKey].signature !== signature) {
      Object.defineProperty(el,identityKey,{configurable:true,value:{signature,id:identify({})}});
    }
    const id = el[identityKey].id;
    controls.push(el);
    rows.push({id,kind,label,options,optionsPartial:kind === "select" && el.options.length > 80,node:tree.id(el),frameId:f.id,rect:tree.rect(el,f),expanded:el.getAttribute("aria-expanded"),
      ...(anchor ? {href:el.href} : {}),simpleSearch:!!simpleSearch,destination,form:identify(form),
      ...(kind === "checkbox" || kind === "radio" ? {checked:el.checked} : {})});
  }
  if (command.op === "inspect") {
    const term = command.query?.trim().toLowerCase(), start = command.offset || 0;
    const matches = term ? rows.filter(r => r.label.toLowerCase().includes(term)) : rows;
    return {rows:matches.slice(start,start+160),epoch:performance.timeOrigin,version:tree.version,total:matches.length,
      limited:scanned > 4500 || tree.partial};
  }
  if (command.epoch !== performance.timeOrigin) return null;
  const match = item => rows.findIndex(r => r.id === item.id && r.kind === item.kind && r.label === item.label &&
    r.destination === item.destination && r.simpleSearch === item.simpleSearch && r.form === item.form);
  const index = match(command.target);
  if (index < 0) return null;
  const target = controls[index], row = rows[index], action = command.action;
  if (row.frameId !== command.target.frameId || row.node !== command.target.node) return null;
  if (row.kind === "link") return command.op === "check" && command.target.href === row.href;
  const edits = [];
  for (const entry of command.fields) {
    const i = match(entry.target);
    const el = controls[i], kind = rows[i]?.kind;
    if (!el || !["field","select","search"].includes(kind) ||
        el !== target && (!target.form || el.form !== target.form)) return null;
    const option = kind === "select" && Array.from(el.options).filter(o => !o.matches(":disabled,[hidden]") && clean(o.textContent) === entry.text);
    if (option && option.length !== 1) return null;
    edits.push({el,text:entry.text,option:option && option[0]});
  }
  if (command.op === "check") return true;
  // A reactive field handler may change the form or its destination
  // synchronously. Bind submission to the exact routing we checked.
  const route = () => {
    const form = target.form;
    return JSON.stringify([location.href,identify(form),form?.action,form?.method,form?.target,form?.enctype,
      target.formAction,target.formMethod,target.formTarget,target.type,target.name,target.getAttribute("aria-label"),
      target.tagName === "BUTTON" && clean(target.innerText),
      form && Array.from(form.elements,f => [identify(f),f.name,f.type,f.disabled])]);
  };
  const approvedRoute = route();
  const accepted = ({el,text,option}) => option ? el.options[el.selectedIndex] === option : el.value === text;
  for (const edit of edits) {
    const {el,text,option} = edit;
    if (route() !== approvedRoute) return null;
    if (!el.isConnected || !visible(el) || el.disabled || el.readOnly || protectedField(el)) return null;
    if (option) el.selectedIndex = option.index;
    else {
      const win = el.ownerDocument.defaultView;
      const prototype = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype,"value").set.call(el,text);
    }
    if (!accepted(edit)) return null;
    el.dispatchEvent(new Event("input",{bubbles:true,composed:true}));
    el.dispatchEvent(new Event("change",{bubbles:true}));
  }
  if (!edits.every(accepted)) return null;
  if (action === "fill" || action === "select") return true;
  if (route() !== approvedRoute || target.closest("[inert],[aria-disabled=true]") || target.matches(":disabled")) return null;
  if (!target.isConnected || !visible(target) || target.disabled || protectedField(target)) return null;
  if (action === "submit" && row.kind === "search") {
    if (!target.form || target.form.method.toLowerCase() !== "get" || new URL(target.form.action).origin !== location.origin) return null;
    target.form.requestSubmit();
  } else if (action === "submit" && row.kind === "submit") {
    if (!target.form || new URL(target.hasAttribute("formaction") ? target.formAction : target.form.action).origin !== row.destination) return null;
    target.form.requestSubmit(target);
  } else if (action === "click" || action === "submit" && row.kind === "button") target.click();
  else return null;
  return true;
}

async function controlProbe(view,page,signal,op,args) {
  const command = {op,url:page.url,...args};
  const {result} = await guardedRead(view,page,signal,() => runGuest(page,signal,guestControls,command,4200,sensitive));
  return result;
}

async function controlDispatch(view,page,signal,args) {
  if (!samePage(page,currentPage(view)) || page.guest.isLoadingMainFrame?.()) return null;
  return runGuest(page,signal,guestControls,{op:"apply",url:page.url,...args},4000,sensitive);
}

module.exports = { controlDispatch, controlProbe };
