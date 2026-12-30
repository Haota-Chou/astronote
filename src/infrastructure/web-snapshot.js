"use strict";

const { isolated, viewerSource } = require("./viewer-runtime.js");

const { labelText, pickControls } = require("../core/web-browse.js");
const { problem } = require("../core/viewer.js");
const { guardedRead } = require("./web-viewer.js");
const { automaticReadLimit, outputLimit } = require("../core/tool-progress.js");

// This function runs inside the connected tab. It returns data, never page
// code. Commands use JSON data. A search term is matched as plain text,
// never as a selector, expression, script, or URL.
function pageProbe(command) {
  if (document.readyState==="loading") return null;
  if (document.documentElement?.localName==="svg" && command.kind==="read") {
    const parts=[];
    const excluded="[data-private],[data-sensitive],[data-redact],[data-confidential],defs,script,style,foreignObject,[hidden],[inert],[aria-hidden=true]";
    let count=0,title="";
    const walker=document.createTreeWalker(document.documentElement,NodeFilter.SHOW_TEXT);
    let node;
    while (count<60000 && parts.length<10000 && (node=walker.nextNode())) {
      count++;
      const parent=node.parentElement,owner=parent?.closest("title,desc,text");
      if (!owner || parent.closest(excluded)) continue;
      if (owner.localName==="text" && !parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      if (owner.localName!=="text" && (parent!==owner || owner.parentElement!==document.documentElement)) continue;
      const fragment=privacy.text(node.data,768000);
      if (!fragment) continue;
      if (owner.localName==="title" && !title) title=fragment.slice(0,160);
      parts.push(fragment);
    }
    const all=parts.join("\n"),offset=command.offset || 0, end=Math.min(offset+6000,all.length);
    if (privacy.unsafe(all)) return null;
    return {title,text:all.slice(offset,end),controls:[],epoch:performance.timeOrigin,
      offset,nextOffset:end<all.length ? end : 0,truncated:end<all.length || parts.length>=10000 || count>=60000};
  }
  if (!document.body) return null;
  const privateArea = "[data-private],[data-sensitive],[data-redact],[data-confidential],input,textarea,select,option,[contenteditable]:not([contenteditable=false]),[role=textbox]," +
    "[hidden],[aria-hidden=true],[inert],dialog:not([open]),[aria-modal=true],details:not([open]) > :not(summary)";
  const ignore = privateArea + ",script,noscript,style,template,object,embed,canvas,audio,video,svg,button,[role=button]";
  const hidden = el => {
    const s = el.ownerDocument.defaultView.getComputedStyle(el);
    return s.display === "none" || s.visibility !== "visible" || s.opacity === "0" || s.contentVisibility === "hidden";
  };
  const visible = el => {
    if (!el?.isConnected || el.closest(privateArea) || privacy.blockedForm(el) || !el.getClientRects().length) return false;
    for (let p = el; p; p = p.parentElement) if (hidden(p)) return false;
    return true;
  };
  const challenge=privacy.challenge(document);
  if (challenge) return command.kind==="read" ? {challenge} : null;
  if (!visible(document.body)) return null;

  const labelFor = el => (el.innerText?.trim() || el.getAttribute("aria-label") || el.title || "")
    .replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
  const controls = [];
  let ordinal = 0;
  const base = "a[href], button, [role=button], [role=link]";
  const selector = command.automatic ? base + ",details > summary,[role=tab]" : base;
  for (const el of document.querySelectorAll(selector)) {
    if (++ordinal > 1200 || controls.length >= 240) break;
    if (el.closest("form") || privacy.aggregatesPrivate(el) || !visible(el) || el.matches("[disabled],[aria-disabled=true],[ping],[form],[formaction],[popovertarget],button[type=submit],button[type=reset]")) continue;
    const label = labelFor(el) || (el.rel === "next" ? "Next" : el.rel === "prev" ? "Previous" : "");
    if (!label || privacy.unsafe(label) || label.length > 160) continue;
    if (el.matches("a[href]")) {
      if (el.getAttribute("href")?.trim() && el.getAttribute("href")?.trim() !== "#") {
        controls.push({ label, href: el.href, download:el.hasAttribute("download"), rel: el.rel === "next" || el.rel === "prev" ? el.rel : "" });
      }
    } else if (!el.closest("a, [href], [data-href], [data-url], [data-action], [role=menuitem]") && typeof el.click === "function") {
      let section;
      if (command.automatic && el.matches("details > summary")) {
        if (el.parentElement.open || el.querySelector("a,button,input")) continue;
        section = "details";
      } else if (command.automatic && el.matches("[role=tab]")) {
        const panel = document.getElementById(el.getAttribute("aria-controls") || "");
        if (!panel?.matches("[role=tabpanel]") || !el.closest("[role=tablist]") ||
            el.getAttribute("aria-selected") === "true" || el.querySelector("a,button,input")) continue;
        section = "tab";
      }
      if (command.kind === "activate" && label === command.label && ordinal === command.ordinal &&
          command.epoch === performance.timeOrigin && section === command.section) {
        if (command.reveal) el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
        const box=el.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2;
        const hit=document.elementFromPoint(x,y);
        if (!hit || !el.contains(hit) || hit.closest("a,input,select,textarea,form,[contenteditable]") ||
            window.visualViewport?.scale!==1) return false;
        const stamp=Symbol.for("astronote.activation.17");
        if (command.reveal) document[stamp]=el;
        return document[stamp]===el ? {x,y} : false;
      }
      controls.push({ label, button: true, ordinal, ...(section ? { section } : {}) });
    }
  }
  if (command.kind === "activate") return false;
  const rootOf = doc => [...doc.querySelectorAll('main,[role="main"]')].find(visible) || doc.body;
  const main = rootOf(document);
  if (main.matches('[aria-busy="true"]')) return { loading: true };
  const scroller = () => {
    const scrollable = e => e.scrollHeight > e.clientHeight + 4 &&
      /^(?:auto|scroll|overlay)$/.test(getComputedStyle(e).overflowY);
    for (let el = main; el; el = el.parentElement) if (scrollable(el)) return el;
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollHeight > root.clientHeight + 4) return root;
    let area = 0, target = root;
    for (const el of Array.from(main.querySelectorAll("article,section,div")).slice(0, 260)) {
      const size = el.clientHeight * el.clientWidth;
      if (size > area && size > 20000 && scrollable(el) && visible(el)) {
        area = size;
        target = el;
      }
    }
    return target;
  };
  const scroll = scroller();
  if (command.kind === "scroll") {
    const box=scroll===document.scrollingElement ? {x:0,y:0,width:innerWidth,height:innerHeight} : scroll.getBoundingClientRect();
    return {x:box.x+box.width/2,y:box.y+box.height/2,dy:command.direction*Math.max(60,scroll.clientHeight*.8)};
  }

  const needle = command.automatic && command.query;
  const offset = command.offset || 0, cap = needle ? 96000 : offset + 6400;
  // Both automatic modes can continue through long articles. The limit
  // for manual connections and the independent find window stay unchanged.
  const extended = command.automatic === true && Number.isSafeInteger(command.ceiling) && command.ceiling > 48000;
  const ceiling = extended ? command.ceiling : 48000;
  const rawLimit = needle ? 2 * cap : extended ? Math.min(2 * ceiling, Math.max(192000, 2 * cap)) : 0;
  // Count the normalized text across nodes. Also bound the raw input, since
  // a single run of whitespace can be much longer than the visible article.
  const locations = [];
  let inspected = 0, clipped = false;
  const text = [], bounds = scroll === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroll.getBoundingClientRect();
  let size = 0, count = 0, blockedFrames = 0, readableFrames = 0, viewportStart = -1;
  function visit(doc, root, level) {
    if (!visible(root) || level > (command.documents ? 12 : 1)) return;
    // Auxiliary panels are usually unrelated navigation. Admit only a marked
    // article note or the visible details of a local expanded button. Never
    // treat these relationships as permission to interact or follow a link.
    let expanded;
    const article = "main,article,[role=main]";
    const peripheral = "nav,menu,footer,header,form,dialog,[role=navigation],[role=banner],[role=menu],[role=dialog]";
    const unrelated = el => /(?:^|[^a-z])(?:ad[s]?|advert\w*|promo\w*|login|profile|account|sidebar|menu|user|sponsor\w*|related|recommend\w*)(?:[^a-z]|$)|广告|账户|登录|个人中心|推荐|菜单/i
      .test(["id","class","title","aria-label"].map(key => el.getAttribute(key) || "").join(" "));
    const articleAside = el => {
      if (!command.documents || !command.automatic || el.closest(peripheral) || unrelated(el) ||
          el.querySelector(privateArea + "," + peripheral + ",iframe,object,embed,button,[role=button],aside") ||
          privacy.aggregatesPrivate(el)) return false;
      const section = el.closest(article);
      if (!section) return false;
      if (el.matches("[role=note],[role=doc-footnote],[role=doc-endnote],.sidenote,.marginnote,.side-note,.margin-note,.footnote")) return true;
      if (!expanded) {
        expanded = new Set();
        const buttons = doc.querySelectorAll("button[aria-expanded=true],[role=button][aria-expanded=true]");
        for (let i = 0; i < Math.min(buttons.length,1200); ++i) {
          const btn = buttons[i];
          const id = btn.getAttribute("aria-controls");
          const target = id === null ? btn.nextElementSibling : id && doc.getElementById(id);
          if (target?.localName === "aside" && btn.closest(article) === target.closest(article) &&
              !btn.closest(peripheral) && !unrelated(btn) && visible(btn) && !privacy.aggregatesPrivate(btn)) expanded.add(target);
        }
      }
      return expanded.has(el);
    };
    const code=privacy.sourceView(doc);
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (node===code || node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      if (node.localName === "form" && privacy.blockedForm(node) || node.matches(ignore + ",nav,footer,[role=navigation],[role=banner]") ||
          hidden(node) || node.localName === "aside" && !articleAside(node)) return NodeFilter.FILTER_REJECT;
      // Standalone navigation labels belong to the host-filtered links section,
      // not in the prose. Preserve inline links that are part of a sentence.
      if (!level && node.matches("a[href]") && !node.closest("p,blockquote,dd,td,h1,h2,h3,h4,h5,h6") &&
          getComputedStyle(node).display !== "inline" && node.textContent.length <= 160) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    });
    const range = doc.createRange();
    let block, line = true;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (clipped || ++count > 24000 || size > cap && (!command.viewport || viewportStart >= 0 && size > viewportStart + 6400)) break;
      if (n.nodeType !== Node.TEXT_NODE) {
        if (n.tagName === "BR") line = true;
        if (n.tagName !== "IFRAME" || privacy.protectedBlock(n) || !visible(n)) continue;
        // Never reach through an origin boundary or a sandbox restriction.
        try {
          const inside = n.contentDocument;
          if (level < (command.documents ? 12 : 1) && inside?.body && (inside.location.origin === location.origin || inside.location.protocol === "about:") && readableFrames < (command.documents ? 48 : 4) &&
              !inside.querySelector('input[type="password"]')) {
            readableFrames++;
            visit(inside, rootOf(inside), level + 1);
            line = true;
          } else blockedFrames++;
        } catch (_) { blockedFrames++; }
        continue;
      }
      if (!n.length || !n.parentElement || privacy.protectedBlock(n.parentElement) || privacy.unsafe(n.data) || n.parentElement.matches("details:not([open])")) continue;
      const length = Math.min(n.length, rawLimit ? rawLimit - inspected : 64000);
      const source = n.substringData(0, length);
      if (rawLimit) inspected += length;
      // Do not join the start of a clipped paragraph to the next paragraph.
      clipped = length < n.length;
      if (!length || length > 8 && !source.trim()) continue;
      range.selectNodeContents(n);
      if (clipped) range.setEnd(n, length);
      const inSource=n.parentElement===code;
      const rects = inSource ? code.getClientRects() : range.getClientRects();
      if (!rects.length) continue;
      const row = n.parentElement.closest("p,li,div,tr,td,th,h1,h2,h3,h4,h5,h6,pre,section,article,aside,blockquote,dt,dd");
      const br = line || row !== block;
      const value = inSource ? source : source.replace(/\s+/g, " ");
      let fragment = br ? value.trimStart() : value;
      if (!fragment) continue;
      if ((needle || extended && !command.viewport) && size >= cap) { clipped = true; break; }
      const leading = value.length - fragment.length;
      if (text.length && br) {
        // Keep related cells together without changing the offset accounting.
        const adjacent = row?.matches("td,th") && block?.matches("td,th") &&
          row.parentElement === block.parentElement && !line;
        text.push(adjacent ? "\t" : "\n");
        size++;
      }
      if (command.viewport && viewportStart < 0 && !level) {
        const box = rects[0];
        if (box.bottom > bounds.top && box.top < bounds.bottom) viewportStart = size;
      }
      if ((needle || extended && !command.viewport) && size + fragment.length > cap) {
        fragment = fragment.slice(0, cap - size);
        clipped = true;
      }
      if (needle) {
        locations.push({ start: size, end: size + fragment.length, node: n, length, leading });
      }
      text.push(fragment);
      size += fragment.length;
      block = row;
      line = false;
    }
  }
  visit(document, main, 0);
  const all = text.join("");
  let start = command.viewport && viewportStart > 0 ? viewportStart : offset;
  // A question supplied with read is a hint, not a mandatory match.
  // Return the opening passage from this same snapshot on a miss. A strict
  // locate still fails. Neither case retries a different tab or a network search.
  const limited = clipped || count > 24000 || blockedFrames > 0;
  let missing = false;
  if (needle) {
    const lower = all.toLowerCase();
    let at = lower.indexOf(needle.toLowerCase());
    if (at >= 0 && lower.length !== all.length) {
      // Lowercasing can add code units, e.g. in a Turkish dotted I.
      let original = 0, folded = 0;
      for (const c of all) {
        folded += c.toLowerCase().length;
        if (folded > at) break;
        original += c.length;
      }
      at = original;
    }
    missing = at < 0;
    if (missing && !command.readOnMiss) return { missing: true, limited };
    if (!missing) {
      const target = locations.find(item => item.start <= at && at < item.end);
      if (target) reveal(target, at);
      start = Math.max(0, at - 500);
    }
  }

  function reveal({ node, length, leading, start }, at) {
    const parent = node.parentElement, doc = node.ownerDocument;
    parent.scrollIntoView({ block: "center", behavior: "instant" });
    const container = doc === document ? scroll : doc.scrollingElement;
    if (!container || parent.getBoundingClientRect().height <= container.clientHeight || !container.contains(parent)) return;
    // Centering a multi-screen paragraph can leave the match off screen.
    // Translate the normalized match back to a range without changing selection.
    let pos = at - start + leading;
    for (const spaces of node.substringData(0, length).matchAll(/\s+/g)) {
      if (spaces.index >= pos) break;
      pos += spaces[0].length - 1;
    }
    if (pos >= length) return;
    const range = doc.createRange();
    range.setStart(node, pos);
    range.setEnd(node, pos + 1);
    const box = range.getBoundingClientRect();
    const top = container === doc.scrollingElement ? 0 : container.getBoundingClientRect().top;
    if (box.height > 0 && (box.top < top || box.bottom > top + container.clientHeight)) {
      container.scrollBy({ top: box.top - top + (box.height - container.clientHeight) / 2, behavior: "instant" });
    }
  }
  if (/[\uDC00-\uDFFF]/.test(all.charAt(start))) start++;
  let part = all.slice(start, start + (needle && !missing ? 2000 : 6000)).replace(/[\uD800-\uDBFF]$/, "");
  // Preserve the real end mark *after* fitting a multibyte response to
  // the active transport. JSON escapes also consume the CLI's byte budget.
  if (command.textBytes && part.length * 6 > command.textBytes) {
    const encoder = new TextEncoder();
    const bytes = n => encoder.encode(JSON.stringify(part.slice(0,n))).length;
    if (bytes(part.length) > command.textBytes) {
      let low = 0, high = part.length;
      while (low + 1 < high) {
        const n = Math.floor((low + high) / 2);
        if (bytes(n) <= command.textBytes) low = n;
        else high = n;
      }
      part = part.slice(0,low).replace(/[\uD800-\uDBFF]$/, "");
    }
  }
  const end = start + part.length;
  const unsafe = privacy.unsafe(part);
  const remains = end < all.length || extended && clipped && all.length >= cap;
  const nextOffset = !unsafe && end > start && remains && end < ceiling ? end : 0;
  // A transient comparison of already scanned text catches ordinary edits
  // in a single-page app. Never used to authorize actions or stored on disk.
  function mark(n) {
    let value = 0;
    for (let i = 0; i < n; i++) value = (Math.imul(value, 31) + all.charCodeAt(i)) | 0;
    return n + ":" + value;
  }
  const keepEdges = extended && (start > 0 || nextOffset);
  const scanLimit = unsafe ? "protected" : remains && !nextOffset ? "range" :
    !nextOffset && count > 24000 ? "nodes" : !nextOffset && clipped ? "raw_text" : "";
  return {
    title: privacy.text(document.title,160), text: unsafe ? "" : keepEdges ? part : part.trim(), controls, epoch: performance.timeOrigin,
    ...(extended && offset ? { startMark: mark(Math.min(start, all.length)) } : {}),
    ...(extended && nextOffset ? { endMark: mark(end) } : {}),
    ...(extended && scanLimit ? { scanLimit } : {}),
    ...(missing ? { hintMiss: true, limited } : {}),
    heading: privacy.text(Array.from(main.querySelectorAll("h1")).find(el => visible(el) && !privacy.aggregatesPrivate(el))?.innerText,90),
    offset: start, nextOffset,
    truncated: unsafe || clipped || count > 24000 || end < all.length || start > 0,
    blockedFrames, readableFrames, position: Math.round(scroll.scrollTop),
    canScroll: scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 2
  };
}

function probe(guest, command) {
  const script = viewerSource(pageProbe) + "(" + JSON.stringify(command) + ")";
  return isolated(guest,script);
}

async function scanPage(view, page, signal, options = {}) {
  const extended = options.automatic === true;
  const ceiling = !extended ? 48000 : options.documents ? outputLimit : automaticReadLimit;
  const read = await guardedRead(view, page, signal, guest => probe(guest, {
    ceiling,
    textBytes: Number.isSafeInteger(options.outputBytes) ? Math.max(64, options.outputBytes - 1400) : 0,
    kind: "read", offset: options.offset || 0, viewport: !!options.viewport,
    automatic: options.automatic === true, documents: options.documents === true, query: options.query,
    readOnMiss: options.automatic === true && options.readOnMiss === true
  }),3500,options.current);
  if (read.error) return { error: read.error };
  const data = read.result;
  if (["captcha","login_required"].includes(data?.challenge)) return problem(data.challenge);
  if (options.query && data?.missing) return { error: data.limited ? "not_found_in_scanned_text" : "not_found_on_page" };
  if (data?.loading === true || typeof data?.text === "string" &&
      /^(?:正在加载|加载中|请稍候|请稍等|loading|please wait)[.。\s…]*$/i.test(data.text)) return { error: "loading" };
  if (typeof data?.text !== "string" || data.text.length > 6000 || !Number.isFinite(data.epoch)) return { error: "unavailable" };
  const controls = pickControls(page.url, data.controls, options.automatic, options.documents);
  const title = labelText(data.title).slice(0, 120);
  const heading = labelText(data.heading).slice(0, 80);
  const offset = Number.isSafeInteger(data.offset) && data.offset >= 0 ? data.offset : 0;
  const nextOffset = Number.isSafeInteger(data.nextOffset) && data.nextOffset > offset && data.nextOffset < ceiling ? data.nextOffset : 0;
  const keepEdges = extended && (offset > 0 || nextOffset);
  const text = data.text.replace(/\u0000/g, "");
  const validMark = s => typeof s === "string" && /^\d{1,8}:-?\d{1,10}$/.test(s);
  return {
    text: keepEdges ? text : text.trim(),
    ...(extended && validMark(data.startMark) ? { startMark: data.startMark } : {}),
    ...(extended && validMark(data.endMark) ? { endMark: data.endMark } : {}),
    ...(extended && ["nodes", "raw_text", "range", "protected"].includes(data.scanLimit) ? { scanLimit: data.scanLimit } : {}),
    ...(options.readOnMiss && data.hintMiss === true
      ? { queryMiss: data.limited ? "not_found_in_scanned_text" : "not_found_on_page" } : {}),
    title: /https?:\/\/|[?&#]\S+=/i.test(title) ? "" : title,
    heading: /https?:\/\/|[?&#]\S+=/i.test(heading) ? "" : heading,
    controls, epoch: data.epoch, position: Number(data.position) || 0,
    canScroll: data.canScroll === true, incomplete: data.truncated === true,
    offset, nextOffset,
    blockedFrames: data.blockedFrames > 0, readableFrames: data.readableFrames > 0
  };
}

module.exports = { probe, scanPage };
