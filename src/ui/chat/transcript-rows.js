"use strict";

const { Component } = require("obsidian");
const { getCurrentLanguage } = require("../../i18n/index.js");

// A callback owns a particular message (and sometimes a particular choice).
// Keep the references and the values at render time. Serializing a message
// here would copy inline images and would miss same-value replacements.
function watchMessage(message) {
  const watched = new Map([[message, null]]);
  // Iterative even for imported data. Never enumerate attachment bytes.
  for (const object of watched.keys()) {
    if (ArrayBuffer.isView(object)) return () => false;
    const entries = Object.entries(object);
    watched.set(object, entries);
    for (const [, child] of entries) {
      if (child && typeof child === "object" && !watched.has(child)) watched.set(child, null);
    }
  }
  return () => {
    for (const [object, entries] of watched) {
      if (Object.keys(object).length !== entries.length) return false;
      for (const [key, value] of entries) {
        if (!Object.hasOwn(object, key) || !Object.is(object[key], value)) return false;
      }
    }
    return true;
  };
}

function sameScope(view, last, conv, vendorId) {
  return last?.ready && last.conv === conv && last.vendorId === vendorId &&
    last.container === view.messagesEl && last.input === view.inputEl &&
    last.journal === view.plugin.journal && last.language === getCurrentLanguage() &&
    last.allowAppend && !conv._unconfirmed?.length &&
    last.workspace === view.plugin.settings.activeWorkspace && last.permission === view.plugin.settings.permissionMode;
}

// Only an append to a completed tail can retain rows. Explicit refreshes,
// searches, a partial page and an interrupted render get a clean owner.
function beginRows(view, conv, vendorId, plan, opts) {
  const container = view.messagesEl;
  const last = view._transcriptRows;
  const total = conv.messages?.length || 0;
  if (opts.earlier) {
    if (!sameScope(view, last, conv, vendorId)) last.allowAppend = false;
    last.ready = false;
    last.start = plan.start;
    return last;
  }
  const reuse = sameScope(view, last, conv, vendorId) && total > last.total &&
    !opts.latest && !opts.find && !opts.later && !plan.page.find && !plan.page.partial &&
    last.end === last.total && plan.start >= last.start && plan.start < last.end &&
    last.rows.size === last.end - last.start && [...last.rows.values()].every(row => row.node.parentNode === container);
  const rows = reuse ? last.rows : new Map();
  const earlier = reuse && last.earlier?.parentNode === container ? last.earlier : null;
  if (reuse) {
    const keep = new Set([earlier]);
    for (const [index, row] of rows) {
      if (index >= plan.start) keep.add(row.node);
      else {
        if (row.owner) view._markdownOwner.removeChild(row.owner);
        rows.delete(index);
      }
    }
    // Reattach only live panels owned by the current run.
    for (const node of Array.from(container.children)) {
      if (!keep.has(node)) node.remove();
    }
  } else {
    if (view._markdownOwner) view.removeChild(view._markdownOwner);
    view._markdownOwner = view.addChild(new Component());
    container.empty();
  }
  return view._transcriptRows = {
    container, conv, vendorId, total, start: plan.start, end: plan.end, rows, earlier,
    input: view.inputEl, journal: view.plugin.journal, language: getCurrentLanguage(),
    workspace: view.plugin.settings.activeWorkspace, permission: view.plugin.settings.permissionMode,
    allowAppend: !conv._unconfirmed?.length, ready: false
  };
}

function mountRow(view, state, index, source, busy, render) {
  const { container, conv, rows, total } = state;
  const msg = conv.messages[index];
  const old = rows.get(index);
  const current = index === total - 1 && !busy && !msg.questionAnswered;
  if (old && old.node.parentNode === container && old.msg === msg && old.source === source &&
      old.unchanged() && (!old.structured || old.asking === current)) {
    if (old.actions && index < total - 1 && !old.actions.classList.contains("is-prior")) {
      old.actions.classList.add("is-prior");
    }
    return;
  }
  const unchanged = watchMessage(msg);
  const owner = msg.role === "user" ? null : view._markdownOwner.addChild(new Component());
  const row = render(owner);
  if (old) {
    if (old.owner) view._markdownOwner.removeChild(old.owner);
    old.node.replaceWith(row.node);
  }
  rows.set(index, { node: row.node, actions: row.actions, asking: row.asking,
    structured: row.structured, msg, owner, source, unchanged });
  return row.reveal;
}

module.exports = { beginRows, mountRow };
