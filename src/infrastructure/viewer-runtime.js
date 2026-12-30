"use strict";

const { secret, adjacentSecret } = require("../core/private-text.js");

// Every shipped viewer program runs outside the document's JavaScript world.
// Only the plugin supplies functions; parameters remain JSON data.
function contentsFor(guest) {
  try {
    const id = guest.getWebContentsId();
    const wc = require("electron").remote?.webContents?.fromId(id);
    return wc?.id === id && wc.getType() === "webview" && !wc.isDestroyed() ? wc : null;
  } catch (_) { return null; }
}

function isolated(guest,code) {
  const wc = contentsFor(guest);
  if (wc?.executeJavaScriptInIsolatedWorld) return wc.executeJavaScriptInIsolatedWorld(975,[{code}],false);
  // A non-Electron test adapter can implement an in-memory isolated VM. Never
  // use a document's main world as a fallback for an Electron webview.
  if (typeof guest?.getWebContentsId !== "function" && typeof guest?.nodeType !== "number" &&
      (typeof process === "undefined" || !process.versions?.electron)) return guest.executeJavaScript(code,false);
  return null;
}

function privacyRules(pattern, adjacentPattern = adjacentSecret.source) {
  const token = new RegExp(pattern,"i");
  const hidden = "[data-private],[data-sensitive],[data-confidential],[data-redact]";
  const block = "p,tr,li,pre,blockquote,figcaption,h1,h2,h3,h4,h5,h6,dt,dd,summary,label,button,div,fieldset,aside";
  const cache = new WeakMap();
  // textContent joins adjacent inline elements without a separator. Match
  // label/value pairs before trimming or slicing, including full-width digits.
  const adjacent = new RegExp(adjacentPattern,"i");
  const unsafe = value => typeof value === "string" && (token.test(value) || adjacent.test(value) ||
    /(?:one[.-]?time[.-]?code|otp|cvv|security code|身份证号|银行卡号|卡号|动态码|校验码|口令|私钥|密码|验证码)\s*[:=： ]\s*\S+|\b(?:\d[ -]?){15,19}\b/i.test(value));
  const text = (s,n = 160) => unsafe(s) ? "" : String(s || "").replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g," ").trim().slice(0,n).replace(/[\uD800-\uDBFF]$/,"");
  // Check a whole logical line before slicing, including fragments separated by
  // inline emphasis, then skip only the corresponding region. Do not aggregate
  // text from nested block containers, scripts, styles or the rest of the page.
  const protectedBlock = el => {
    if (!el?.nodeType || el.nodeType !== 1) return null;
    const marker = el.closest(hidden);
    if (marker) return marker;
    const row = el.closest(block) || el;
    if (!cache.has(row)) {
      let found = false;
      if (!row.matches("html,head,script,style,template,noscript,select,option,textarea,input")) {
        const skip = "script,style,noscript,template,select,input,textarea,iframe,object,embed";
        if (!row.querySelector(block + "," + skip)) found = unsafe(row.textContent);
        else {
          let line = "";
          for (const node of row.childNodes) {
            if (node.nodeType === 3) line += node.data;
            else if (node.nodeType === 1 && !node.matches(block + "," + skip) && !node.querySelector(block + "," + skip)) line += node.textContent;
            else line += "\n";
          }
          found = unsafe(line);
        }
      }
      cache.set(row,found);
    }
    return cache.get(row) ? row : null;
  };
  const aggregatesPrivate = el => !!(el && (protectedBlock(el) || el.querySelector?.(hidden) ||
    unsafe(el.getAttribute?.("aria-label")) || unsafe(el.getAttribute?.("title")) || unsafe(el.textContent)));
  // University CMS templates sometimes wrap the whole article in a form.
  // Expose static prose only. Do not grant a new click, submit or fill path.
  const forms = new WeakMap();
  const blockedForm = el => {
    for (let p = el; p?.nodeType === 1; p = p.getRootNode?.()?.host) {
      const form = p.closest("form");
      if (!form) continue;
      if (!forms.has(form)) {
        let blocked = true;
        try {
          // elements includes controls associated with the form from outside.
          // Also reject non-native controls and clobbered named properties.
          const area = ["action","name","id","aria-label"].map(k => form.getAttribute(k)).join(" ");
          blocked = form.elements?.length !== 0 ||
            /(?:login|signin|signup|checkout|payment|password|passcode|verify|captcha|otp|oauth|authenticat|account|wallet|密码|验证|登录|支付|付款|账户)/i.test(area) ||
            !!form.querySelector("input,button,label,select,textarea,option,output,fieldset,object,embed,iframe,[contenteditable],[role=textbox],[role=searchbox],[role=combobox],[role=checkbox],[role=switch],[role=button],[role=radio],[role=spinbutton],[role=slider],[formaction]") ||
            !form.querySelector("article,main,[role=main],p,h1,h2,blockquote");
        } catch (_) { /* Unsupported or shadowed form APIs stay private. */ }
        forms.set(form,blocked);
      }
      if (forms.get(form)) return true;
    }
    return false;
  };
  // Decide from the rendered document. Auth and OAuth are also common
  // documentation topics. Never inspect the current value of a field.
  const challenge = doc => {
    const shown = el => el.getClientRects().length &&
      !el.closest?.("[inert],[hidden],[aria-hidden=true]") &&
      (!el.checkVisibility || el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
    const find = selector => Array.from(doc.querySelectorAll(selector)).find(shown);
    if (/^(?:captcha|人机验证|安全验证|verify you are human|just a moment)[… .-]*$/i.test(doc.title) ||
        find('.g-recaptcha,.h-captcha,.cf-turnstile,[data-sitekey][class*=captcha i],#challenge-running,'+
          'iframe[src*="/recaptcha/"],iframe[src*="challenges.cloudflare.com/"],iframe[src*="hcaptcha.com/"],'+
          'input[name*=captcha i],input[id*=captcha i],img[alt*=captcha i]')) return "captcha";
    const field = find('input[type="password"],input[autocomplete~=one-time-code],input[autocomplete~=current-password],'+
      'input[name="otp" i],input[id="otp" i],input[placeholder*="验证码"]');
    const area = field?.closest?.("form,dialog,[role=dialog],[aria-modal=true]") || field;
    const login = find('[role=dialog][aria-label*="sign in" i],[aria-modal=true][aria-label*="登录"],'+
      'form[action*="/login"] input[autocomplete=username],form[action*="/signin"] input[type=email]');
    if (login || area?.matches?.('dialog,[aria-modal=true],[role=dialog]')) return "login_required";
    if (!area) return "";
    const normal=Array.from(doc.querySelectorAll('article,main p,[role=main] p,video,canvas,iframe,input[type=search],main li,h2,[role=tab],main button[type=button]'))
      .some(el=>shown(el) && !area.contains(el) && !el.closest("dialog,[role=dialog],[aria-modal=true]"));
    return normal ? "" : "login_required";
  };
  // GitHub paints source lines in an aria-hidden layer. The accessible
  // duplicate is the initial TEXT NODE of a standalone cursor surface.
  // Never inspect .value, an editable draft, a form, or a clone on another site.
  const sourceView = doc => {
    if (doc.location?.origin!=="https://github.com" ||
        !/^\/[^/]+\/[^/]+\/blob\/.+/.test(doc.location.pathname)) return null;
    const el=doc.querySelector("main textarea#read-only-cursor-text-area.react-blob-print-hide");
    if (!el || el.form || el.closest(hidden+",[hidden],[inert],[aria-hidden=true],[contenteditable],form,dialog,[role=dialog]") ||
        el.getAttribute("aria-readonly")!=="true" || !["","off"].includes(el.autocomplete) || el.hasAttribute("name") || !el.getClientRects().length ||
        !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return null;
    return el;
  };
  return {unsafe,text,protectedBlock,aggregatesPrivate,blockedForm,challenge,sourceView};
}

const privacyCode = "(" + privacyRules.toString() + ")(" + JSON.stringify(secret.source) + "," + JSON.stringify(adjacentSecret.source) + ")";
function viewerSource(program) {
  return "((privacy)=>(" + program.toString() + "))(" + privacyCode + ")";
}

module.exports = { contentsFor, isolated, viewerSource, privacyRules };
