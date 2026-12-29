"use strict";

const { within } = require("./web-navigation.js");
const { contentsFor, isolated, viewerSource } = require("./viewer-runtime.js");

function runGuest(page,signal,fn,args = {},ms = 5000,extra = null) {
  return within(signal,ms,() => {
    const guest = page.guest;
    if (!guest?.isConnected || guest.getURL() !== page.url || guest.isLoadingMainFrame?.()) return null;
    const code = "(" + fn.toString() + ")(" + viewerSource(guestTree) + "(" + JSON.stringify(page.url) +
      ")," + JSON.stringify(args) + "," + (extra ? extra.toString() : "null") + ")";
    return isolated(guest,code);
  });
}

// This bounded index is built fresh on every operation. Frame IDs denote a
// particular Document, not a mutable frame index or a CSS selector.
function guestTree(expected) {
  if (location.href !== expected || !document.body || document.readyState === "loading") return {error:"loading"};
  const vault = Symbol.for("astronote.viewer.index.10");
  if (!document[vault]) {
    const ids = new WeakMap(), observed = new WeakSet();
    let counter = 0, version = 0;
    const changed = () => ++version;
    const watch = root => {
      if (observed.has(root)) return;
      observed.add(root);
      new MutationObserver(changed).observe(root,{subtree:true,attributes:true,childList:true,characterData:true});
      for (const name of ["scroll","input","change","reset","resize"]) root.addEventListener(name,changed,true);
    };
    const id = el => {
      if (!el) return 0;
      if (!ids.has(el)) ids.set(el,++counter);
      return ids.get(el);
    };
    Object.defineProperty(document,vault,{value:Object.freeze({id,watch,revision:() => version})});
  }
  const {id,watch,revision} = document[vault];
  const {text:clean,unsafe:confidential,aggregatesPrivate,protectedBlock,blockedForm} = privacy;
  const secret = /(?:password|passwd|passcode|secret|security.?code|\b(?:pin|otp|cvv|cvc|token|iban|pwd)\b|credit.?card|card.?number|cc-|payment|one.time.code|captcha|authenticat|verification.?code|wallet|密[码碼]|口令|密[钥鑰]|验证码|驗證碼|校验码|校驗碼|银行卡|銀行卡|身份[证證]|支付|转账|轉帳|助记词|助記詞|动态码|動態碼|扫码登录|付款|结算|結算)/i;
  const forbidden = "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],object,embed,applet,[data-private],[data-sensitive]";
  const visible = el => !!el?.getClientRects().length && !el.closest("[hidden],[inert],[aria-hidden=true],details:not([open]) > :not(summary)") &&
    el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  // A benign accessible name must not override a sensitive associated label.
  // Inspect static labels only. No field value is needed, even to classify it.
  const sensitiveField = el => {
    if (["password","file"].includes(el.type)) return true;
    if (!el.matches("input:not([type=button],[type=submit]),textarea,select,[contenteditable],[role=textbox],[role=searchbox],[role=combobox]")) return false;
    if (secret.test([el.autocomplete,el.name,el.id,el.placeholder,el.getAttribute("aria-label"),el.getAttribute("title")].join(" "))) return true;
    const root = el.getRootNode();
    const refs = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).filter(Boolean);
    const labels = Array.from(el.labels || []);
    if (refs.length + labels.length > 32) return true;
    for (const key of refs) {
      const label = root.getElementById?.(key);
      if (label) labels.push(label);
    }
    return labels.some(label => label !== el && (label.matches("[data-private],[data-sensitive],[data-redact],[data-confidential]") ||
      secret.test(label.innerText || label.textContent || "") || secret.test(label.getAttribute("aria-label") || "")));
  };
  const auth = doc => {
    const path = doc.location.pathname;
    if (/\/(?:captcha|verify-human|challenge)(?:[/.]|$)/i.test(path) ||
        /^(?:captcha|人机验证|安全验证|verify you are human|just a moment)[… .-]*$/i.test(doc.title)) return "captcha";
    if (/(?:^|\.)(?:passport|sso|accounts|idp|auth|wallet|bank)\./i.test(doc.location.hostname) ||
        /(?:\/|^)(?:login|signin|logon|signup|checkout|payment|authorize|oauth2?|password|sso|billing|pay)(?:[/.?#]|$)/i.test(path)) return "login_required";
    const field = Array.from(doc.querySelectorAll('input[type="password"],input[autocomplete="one-time-code"]')).find(visible);
    if (!field) return "";
    const area = field.closest("form,dialog,[role=dialog],[aria-modal=true]") || field;
    const normal = Array.from(doc.querySelectorAll('article,main p,[role=main] p,video,canvas,iframe,input[type=search],nav a,a[href],main li,h2,[role=tab]'))
      .some(el => visible(el) && !area.contains(el) && !el.closest("dialog,[role=dialog],[aria-modal=true]"));
    return normal ? "" : "login_required";
  };
  const error = auth(document);
  if (error) return {error};
  const frames = [], entries = [], masks = [], locked = new Set();
  let partial = false, count = 0;
  const rect = (el,f) => {
    const r = el.getBoundingClientRect();
    return {x:f.x + r.x*f.sx,y:f.y + r.y*f.sy,width:r.width*f.sx,height:r.height*f.sy};
  };
  const mask = (el,f,reason) => {
    if (!el || locked.has(el)) return;
    locked.add(el);
    let r = rect(el,f);
    if ((!r.width || !r.height) && el.childNodes.length && getComputedStyle(el).display === "contents") {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      r = rect(range,f);
    }
    if (r.width > 0 && r.height > 0 && r.x < innerWidth && r.y < innerHeight && r.x+r.width > 0 && r.y+r.height > 0)
      masks.push({...r,reason});
  };
  const walk = (root,f,depth) => {
    if (depth > 16) { partial = true; return; }
    watch(root);
    f.roots.push(root);
    for (const el of root.querySelectorAll("*")) {
      if (++count > 60000) { partial = true; return; }
      const withheld = protectedBlock(el);
      if (withheld) {
        mask(withheld,f,"private_text");
        if (withheld !== el) mask(el,f,"private_text");
        continue;
      }
      if (el.shadowRoot) walk(el.shadowRoot,f,depth+1);
      if (el.matches("script,style,template,noscript,meta,title,head,link,br,option,source,track")) continue;
      if (el.matches("iframe,frame")) {
        if (!el.getClientRects().length) continue;
        const r = rect(el,f), child = {id:"u"+id(el),parent:f.id,rect:r,allowed:false,element:el,reason:"cross_origin"};
        frames.push(child);
        try {
          const doc = el.contentDocument;
          if (doc?.body && doc.defaultView && (doc.location.protocol === "about:" || doc.location.origin === location.origin)) {
            const style = getComputedStyle(el);
            const why = auth(doc) || (doc.readyState === "loading" ? "loading" : "");
            if (why) child.reason = why;
            else if (depth >= 12 || frames.length > 48 || style.transform !== "none" || !el.offsetWidth || !el.offsetHeight ||
              !doc.defaultView.innerWidth || !doc.defaultView.innerHeight || !visible(el)) child.reason = "unreliable_geometry";
            else {
              const sx = r.width / el.offsetWidth, sy = r.height / el.offsetHeight;
              Object.assign(child,{id:"f"+id(doc),allowed:true,doc,x:r.x+sx*el.clientLeft,y:r.y+sy*el.clientTop,sx,sy,roots:[],reason:""});
              walk(doc,child,depth+1);
            }
          }
        } catch (_) { child.allowed = false; child.reason = "restricted"; }
        if (!child.allowed) mask(el,f,child.reason);
        continue;
      }
      if (el.matches(forbidden)) {
        const hidden = el.matches('input[type="hidden"]');
        if (!hidden) {
          const sensitive = sensitiveField(el);
          mask(el,f,sensitive ? "protected_field" : "input");
          if (sensitive) mask(el.closest("form,dialog,[role=dialog],fieldset,label"),f,"protected_form");
        }
      } else if (el.matches("video") && (el.mediaKeys || el.webkitKeys || el.srcObject || el.controlsList?.contains("nodownload"))) mask(el,f,"protected_media");
      else if (/captcha|qrcode|qr-code|verification-code|password|card.number|otp-code|paycode|验证码|驗證碼|二維碼|二维码/i.test([el.id,el.getAttribute("class"),el.getAttribute("alt")].join(" "))) mask(el,f,"protected_area");
      else if (Array.from(el.childNodes || []).some(n => n.nodeType === 3 && confidential(n.data))) mask(el,f,"private_text");
      entries.push({el,f});
    }
  };
  const main = {id:"f0",parent:null,allowed:true,x:0,y:0,sx:1,sy:1,roots:[],doc:document};
  frames.push(main);
  walk(document,main,0);
  const privateNode = el => {
    for (let p = el; p; p = p.parentElement || p.getRootNode().host) if (locked.has(p) || protectedBlock(p)) return true;
    return false;
  };
  const frame = key => frames.find(f => f.id === (key || "f0") && f.allowed);
  const viewport = {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollX,scrollY,
    clientWidth:document.documentElement.clientWidth,clientHeight:document.documentElement.clientHeight,
    pageHeight:document.scrollingElement.scrollHeight,pageWidth:document.scrollingElement.scrollWidth};
  const epoch = performance.timeOrigin;
  const version = [epoch,revision(),viewport.width,viewport.height,scrollX,scrollY,devicePixelRatio].join("/");
  return {epoch,version,revision,viewport,frames,entries,masks,partial,frame,rect,id,clean,visible,privateNode,secret,sensitiveField,confidential,aggregatesPrivate,blockedForm};
}

module.exports = { contentsFor, runGuest, guestTree };
