"use strict";

const { tabPage } = require("../infrastructure/viewer-tabs.js");
const { currentPage, mainLeaf, samePage } = require("../infrastructure/web-viewer.js");
const { connectTab, grantedPage } = require("./web-link.js");

// Only this binding may advance the target. Focusing a different pane does
// not move a reader, and a rejected redirect must also block named reads.
function webTarget(view, session, initial, clearControls) {
  let source = initial.leaf, active = initial.page, file = initial.file;
  let reader, link, blocked = false;
  const diverted = new WeakSet();
  const observed = () => active && !diverted.has(active.guest) && grantedPage(view,source,active.guest);
  const boundPage = () => {
    const page = observed();
    return samePage(active,page) ? page : null;
  };
  const focused = () => mainLeaf(view) === source && file === source?.view?.file &&
    (active ? samePage(active,currentPage(view)) : !currentPage(view));

  function select(leaf, page, search = false) {
    source = leaf;
    file = leaf.view?.file;
    active = page;
    blocked = search;
    if (page) session.tabs?.select(leaf, page);
  }

  function attach(page, create) {
    if (!session.current() || !samePage(active, page) || diverted.has(page.guest)) return null;
    link = connectTab(view, page, true, source);
    if (!link) return null;
    try {
      reader = create(link);
      return reader;
    } catch (error) {
      detach();
      throw error;
    }
  }

  function detach() {
    const previous = link, open = reader;
    reader = link = null;
    try { previous?.disconnect(); } catch (_) { /* The guest has exited. */ }
    try { open?.close(); } catch (_) { /* The reader was already stopped. */ }
  }

  function refresh(busy) {
    if (!active || reader?.moving || session.creating || busy) return;
    const page = observed();
    if (samePage(active,page) && !reader?.signal.aborted) return;
    clearControls();
    detach();
    if (page && new URL(page.url).origin === new URL(active.url).origin) {
      active = page;
      session.tabs?.select(source,active);
    }
  }

  // The reader has rechecked the clicked link and settled two consecutive
  // observations. Advance the binding before it releases the moving flag.
  // A changed leaf, different guest or revoked grant cannot take this path.
  function acceptMove(run, before, after) {
    if (run !== reader || !session.current() ||
        !samePage(active,before) || !samePage(after,observed()) ||
        before.guest !== after.guest || !samePage(run.current(),after)) return false;
    if (!samePage(before,after)) clearControls();
    active = after;
    session.tabs?.select(source,after);
    return true;
  }

  function endMove() {
    const dest = session.moving;
    session.moving = null;
    session.creating = false;
    // Adopt only a target the requested action addressed, never an unrelated
    // tab that happened to be visible when the operation completed.
    if (!dest || !session.current()) return;
    session.tabs?.clear();
    select(dest, tabPage(view,dest));
  }

  function rejectMove() {
    const code = reader?.navigationProblem;
    if (code) {
      if (active && code === "unexpected_navigation") diverted.add(active.guest);
      detach();
      clearControls();
    }
    return code;
  }

  return {
    get page() { return active; },
    get leaf() { return source; },
    get reader() { return reader; },
    get blocked() { return blocked; },
    observed, boundPage, focused, select, attach, detach, refresh, acceptMove, endMove, rejectMove,
    diverted: guest => diverted.has(guest),
    allowArrival: guest => diverted.delete(guest)
  };
}

module.exports = { webTarget };
