"use strict";

const { guardedRead, currentPage, samePage } = require("./web-viewer.js");
const { sensitive } = require("../core/web-browse.js");
const { within } = require("./web-navigation.js");

// Fixed code inside the current Web viewer. No model selectors, JS, arbitrary
// event sequences, field values from the page, cookies or browser history.
function guestControls(command, consequential) {
  if (!document.body || document.readyState === "loading" || location.href !== command.url) return null;
  const clean = v => (v || "").replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g," ").trim().slice(0,160);
  const visible = el => el.getClientRects().length && !el.closest("[hidden],[inert],[aria-hidden=true],details:not([open]) > :not(summary)") &&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  const privateText = /(?:pass(?:word|code|wd)|\b(?:pass|pin|otp)\b|token|secret|security.?code|credit.?card|cvv|cvc|card.?number|cc-|payment|one-time|authenticat|verification.?code|wallet|pin.?code|密码|口令|密钥|验证码|银行卡|身份证|支付|转账|助记词|登录|登入|注册|付款|结算|购买)/i;
  const protectedField = el => ["password","file"].includes(el.type) ||
    privateText.test([el.autocomplete,el.name,el.id,el.placeholder,el.getAttribute("aria-label")].join(" "));
  const inputs = Array.from(document.querySelectorAll("input:not([type=hidden]),textarea,select,[contenteditable=true]"));
  if (inputs.length > 1800 || inputs.some(el => visible(el) && protectedField(el)) ||
      /(?:\/|^)(?:login|signin|logon|signup|checkout|payment|authorize|oauth2?|password|sso)(?:[/.?#]|$)/i.test(location.pathname)) return null;
  if (command.op === "capture") {
    if (Array.from(document.querySelectorAll("iframe,object,embed,video")).some(visible) ||
        inputs.some(el => visible(el) && (el.matches("[contenteditable=true],textarea,input:not([type=search],[type=checkbox],[type=radio],[type=button],[type=submit],[type=range])") ||
          el.matches("[type=search]") && !el.matches(":placeholder-shown")))) return null;
    return {epoch:performance.timeOrigin};
  }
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
  const query = "button,[role=button],[role=tab],[role=switch],details > summary,input:not([type=hidden]),textarea,select";
  let scanned = 0;
  for (const el of document.querySelectorAll(query)) {
    if (++scanned > 1800 || rows.length >= 350) break;
    if (el.closest("a[href],[inert],[aria-disabled=true],[contenteditable=true]") || el.matches(":disabled,[readonly],[disabled]") || !visible(el)) continue;
    const form = el.form, type = el.type, role = el.getAttribute("role");
    const field = el.matches("input,textarea,select");
    if (field && !["text","search","textarea","url","email","tel","number","date","checkbox","radio","button","submit","select-one"].includes(type)) continue;
    if (el.matches("[formtarget]:not([formtarget='_self']),[popovertarget],button[type=reset]") || protectedField(el)) continue;
    if (form && (form.target && form.target !== "_self" || form.querySelector("input[type=password],input[type=file],input[autocomplete=one-time-code]"))) continue;
    let destination = "", risky = false;
    if (form) {
      const url = new URL(el.hasAttribute("formaction") ? el.formAction : form.action || location.href,location.href);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || privateText.test(url.pathname)) continue;
      destination = url.origin;
      try { risky = consequential.test(decodeURIComponent(url.pathname + url.search)); }
      catch (_) { risky = true; }
    }
    const label = clean(el.getAttribute("aria-label") || el.labels?.[0]?.innerText ||
      (field ? el.placeholder || el.title || el.name : el.innerText || el.title) || el.id);
    if (!label || privateText.test(label) || /[?&]\w+=|:\/\//.test(label)) continue;
    const search = type === "search" || (type === "text" &&
      (/^(?:q|s|search|keyword|query)$/i.test(el.name) || /搜索|检索|查找|\bsearch\b/i.test(label) || role === "searchbox"));
    const kind = search ? "search" : type === "select-one" ? "select" : ["checkbox","radio"].includes(type) ? type :
      field && !["button","submit"].includes(type) ? "field" : type === "submit" && form ? "submit" :
      el.matches("details > summary") ? "details" : role === "tab" ? "tab" : "button";
    const options = kind === "select" ? Array.from(el.options).slice(0,80).filter(o => !o.matches(":disabled,[hidden]")).map(o => clean(o.textContent)) : undefined;
    const fields = form && Array.from(form.elements);
    const simpleSearch = kind === "search" && !risky && form && destination === location.origin && form.method.toLowerCase() === "get" &&
      fields.every(f => f === el || f.disabled || f.type === "submit" || f.type === "button");
    const signature = JSON.stringify([identify(el),el.id,el.name,role,type,label,kind,el.checked,el.getAttribute("aria-pressed"),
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
    rows.push({id,kind,label,options,simpleSearch:!!simpleSearch,destination,form:identify(form),
      ...(kind === "checkbox" || kind === "radio" ? {checked:el.checked} : {})});
  }
  if (command.op === "inspect") return {rows,epoch:performance.timeOrigin};
  if (command.epoch !== performance.timeOrigin) return null;
  const match = item => rows.findIndex(r => r.id === item.id && r.kind === item.kind && r.label === item.label &&
    r.destination === item.destination && r.simpleSearch === item.simpleSearch && r.form === item.form);
  const index = match(command.target);
  if (index < 0) return null;
  const target = controls[index], row = rows[index], action = command.action;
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
      const prototype = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype,"value").set.call(el,text);
    }
    if (!accepted(edit)) return null;
    el.dispatchEvent(new Event("input",{bubbles:true}));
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

function script(page,op,args) {
  return "(" + guestControls.toString() + ")(" + JSON.stringify({op,url:page.url,...args}) + "," + sensitive.toString() + ")";
}

async function controlProbe(view,page,signal,op,args) {
  const {result} = await guardedRead(view,page,signal,guest => guest.executeJavaScript(script(page,op,args),false));
  return result;
}

async function controlDispatch(view,page,signal,args) {
  if (!samePage(page,currentPage(view)) || page.guest.isLoadingMainFrame?.()) return null;
  return within(signal,4000,() => page.guest.executeJavaScript(script(page,"apply",args),false));
}

async function captureViewer(view,page,signal) {
  const before = await controlProbe(view,page,signal,"capture");
  if (!Number.isFinite(before?.epoch)) return null;
  const {result} = await guardedRead(view,page,signal,async guest => {
    const frame = await guest.capturePage();
    if (frame?.isEmpty()) return null;
    const size = frame.getSize();
    if (!size.width || !size.height) return null;
    const ratio = Math.min(1,1440 / size.width,1600 / size.height);
    const scaled = ratio < 1 ? frame.resize({width:Math.round(size.width * ratio),height:Math.round(size.height * ratio)}) : frame;
    const jpeg = scaled.toJPEG(82);
    return jpeg.length && jpeg.length <= 2000000 ? {mimeType:"image/jpeg",data:jpeg.toString("base64")} : null;
  });
  const after = result && await controlProbe(view,page,signal,"capture");
  return after?.epoch === before.epoch ? result : null;
}

module.exports = { captureViewer, controlDispatch, controlProbe };
