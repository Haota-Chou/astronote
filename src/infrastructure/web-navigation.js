"use strict";

const { probe, scanPage } = require("./web-snapshot.js");
const { samePage } = require("./web-viewer.js");
const { sideEffectUrl } = require("../core/web-address.js");
const { safeLink } = require("../core/web-browse.js");

function within(signal, ms, task) {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const stop = () => finish(null);
    const timer = setTimeout(stop, ms);
    function finish(result) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve(result);
    }
    signal.addEventListener("abort", stop, { once: true });
    try { Promise.resolve(task()).then(finish, stop); } catch (_) { stop(); }
  });
}

function delay(signal, duration) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const id = setTimeout(finish, duration);
    function finish() {
      clearTimeout(id);
      signal.removeEventListener("abort", finish);
      resolve(!signal.aborted);
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

async function settle(view, run, previous, viewport) {
  const until = Date.now() + 5200;
  let last = null;
  while (Date.now() < until && await delay(run.signal, last ? 130 : 110)) {
    const page = run.current();
    if (!page || (run.expected && run.expected !== page.url && !page.guest.isLoadingMainFrame?.())) break;
    if (page.guest.isLoadingMainFrame?.()) continue;
    const next = await scanPage(view, page, run.signal, { current: run.current, viewport, automatic: run.automatic, documents: run.documents, outputBytes: run.outputBytes });
    if (next.error || (!next.text && !next.controls.length)) continue;
    if (!viewport && samePage(previous.page, page) && next.text === previous.data.text &&
        next.title === previous.data.title && next.epoch === previous.data.epoch) continue;
    if (last && samePage(last.page, page) && next.text === last.data.text &&
        next.epoch === last.data.epoch && next.controls.length === last.data.controls.length) return { page, data: next };
    last = { page, data: next };
  }
  return { error: run.signal.aborted ? "stopped" : "not_ready" };
}

// Revalidate the live document and target at click time. Only resolved,
// same-origin anchor destinations are loaded. We never fire anchor handlers,
// send form data, ask for a trusted user gesture or open a second tab.
async function navigate(view, run, previous, target) {
  const { page } = previous;
  const { guest } = page;
  if (!samePage(page, run.current()) || guest.isLoadingMainFrame?.()) return { error: "changed" };
  const fresh = await scanPage(view, page, run.signal, { current: run.current, automatic: run.automatic, documents: run.documents });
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
    const ok = await within(run.signal, 8500, async () => {
      if (scroll) return !!(await probe(guest, { kind: "scroll", direction: target.direction }));
      if (target.href) {
        await guest.loadURL(target.href);
        return true;
      }
      if (target.button && target.ordinal) {
        const section = ["tab", "details"].includes(target.kind) ? target.kind : undefined;
        return await probe(guest, { kind: "activate", epoch: fresh.epoch, ordinal: target.ordinal,
          label: target.label, automatic: run.automatic, section }) === true;
      }
      return false;
    });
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
