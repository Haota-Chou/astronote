"use strict";

const { probe, scanPage } = require("./web-snapshot.js");
const { samePage,currentPage } = require("./web-viewer.js");
const { sideEffectUrl } = require("../core/web-address.js");
const { safeLink,sensitive } = require("../core/web-browse.js");

const { delay,within } = require("./viewer-time.js");
const { nativeInput } = require("./viewer-input.js");
const { guardInput } = require("./input-boundary.js");

async function settle(view, run, previous, viewport) {
  const until = Date.now() + 5200;
  let last = null;
  while (Date.now() < until && await delay(run.signal, last ? 130 : 110)) {
    const page = run.current();
    if (!page || (run.expected && run.expected !== page.url && !page.guest.isLoadingMainFrame?.())) break;
    if (page.guest.isLoadingMainFrame?.()) continue;
    const next = await scanPage(view, page, run.signal, { current: run.current, viewport, automatic: run.automatic, documents: run.documents, outputBytes: run.outputBytes });
    if (next.code==="captcha" || next.code==="login_required") return next;
    if (next.error || (!next.text && !next.controls.length)) continue;
    if (!viewport && samePage(previous.page, page) && next.text === previous.data.text &&
        next.title === previous.data.title && next.epoch === previous.data.epoch) continue;
    if (last && samePage(last.page, page) && next.text === last.data.text &&
        next.epoch === last.data.epoch && next.controls.length === last.data.controls.length) return { page, data: next };
    last = { page, data: next };
  }
  return { error: run.signal.aborted ? "stopped" : "not_ready" };
}

// Navigate anchors by URL. Only send input after finding the same live
// button at the cursor again, and keep the request guard active throughout.
async function readingGesture(view,run,page,target,fresh,scroll) {
  const valid=()=>samePage(page,run.current()) && samePage(page,currentPage(view));
  if (!valid() || !scroll && (!target.button || !target.ordinal || sensitive.test(target.label))) return false;
  const input=nativeInput(page,run.signal,valid);
  if (!input?.focus()) return false;
  const read=reveal=>within(run.signal,3000,()=>probe(page.guest,scroll
    ? {kind:"scroll",direction:target.direction}
    : {kind:"activate",reveal,epoch:fresh.epoch,ordinal:target.ordinal,label:target.label,
       automatic:run.automatic,section:["tab","details"].includes(target.kind)?target.kind:undefined}));
  const scope=run.guard || {current:valid,signal:run.signal,confirm:async()=>false,
    navigation:{blocked:raw=>new URL(raw).origin!==new URL(page.url).origin}};
  const result=await guardInput(scope,page,{label:target.label},async()=>{
    const point=await read(true);
    if (!point) return false;
    const ok=await input.pointer({...point,action:scroll?"scroll":"click"},async()=>{
      const next=await read(false);
      return next && next.x===point.x && next.y===point.y;
    });
    if (ok) await delay(run.signal,200);
    return ok;
  });
  return result.sent;
}

async function navigate(view, run, previous, target) {
  const { page } = previous;
  const { guest } = page;
  if (!samePage(page, run.current()) || guest.isLoadingMainFrame?.()) return { error: "changed" };
  const fresh = await scanPage(view, page, run.signal, { current: run.current, automatic: run.automatic, documents: run.documents });
  if (fresh.code==="captcha" || fresh.code==="login_required") return fresh;
  if (fresh.error || !samePage(page, run.current()) || previous.data.epoch !== fresh.epoch) return { error: "changed" };
  const scroll = target.direction === 1 || target.direction === -1;
  if (!scroll && !target.back && !fresh.controls.some(item => item.label === target.label &&
    item.href === target.href && item.kind === target.kind && item.ordinal === target.ordinal && item.button === target.button)) return { error: "stale_link" };
  if (target.href && !target.back && safeLink(page.url, target.href, run.documents) !== target.href) return { error: "invalid_link" };
  if (target.href && new URL(target.href).origin !== run.origin) {
    if (!run.follow || !run.automatic) return { error: "A separate site requires automatic browsing." };
    return {followed:await run.follow({url:target.href,page})};
  }
  if (target.href) {
    if (run.navigation) {
      const refusal = await run.navigation.authorize(target.href);
      if (refusal) return refusal;
    } else if (sideEffectUrl(target.href)) return {error:"Not a reading action."};
    if (!samePage(page,run.current())) return {error:"changed"};
  }

  run.moving = true;
  run.expected = target.href || (scroll ? page.url : "");
  try {
    const ok=target.href ? await within(run.signal,8500,async()=>{
      await guest.loadURL(target.href);
      return true;
    }) : await readingGesture(view,run,page,target,fresh,scroll);
    if (!ok || !run.current()) return { error: run.signal.aborted ? "stopped" : "navigation_failed" };
    const result = await settle(view, run, previous, scroll);
    if (result.page && run.acceptMove && (run.expected && result.page.url !== run.expected ||
        !run.acceptMove(run,page,result.page))) return { error: "changed" };
    return result;
  } finally {
    run.moving = false;
    run.expected = "";
  }
}

module.exports = { delay, navigate, within };
