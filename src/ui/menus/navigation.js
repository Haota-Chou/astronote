"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

function focusMenuTarget(target) {
  if (!target?.isConnected) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}

// A background history scan may insert or reorder results while the user
// navigates. Match by conversation identity without putting IDs in the DOM.
const choiceKeys = new WeakMap();

function markChoice(target, key) {
  choiceKeys.set(target, key);
}

function rememberChoice(list, fallback) {
  const active = list.ownerDocument.activeElement;
  if (!list.contains(active)) return () => {};
  const key = choiceKeys.get(active);
  return () => {
    if (key != null) {
      for (const button of list.querySelectorAll('button, [role="button"]')) {
        if (choiceKeys.get(button) === key) return focusMenuTarget(button);
      }
    }
    focusMenuTarget(fallback);
  };
}

// A text field keeps its native Home/End keys. Moving above the first
// result returns to the query so it can be refined without a mouse.
function navigateChoices(ev, choices, search) {
  if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey ||
      ev.isComposing || ev.keyCode === 229 || !choices.length) return;
  const move = ev.key === "ArrowDown" || ev.key === "ArrowUp";
  if (!move && (ev.target === search || (ev.key !== "Home" && ev.key !== "End"))) return;
  ev.preventDefault();
  ev.stopPropagation();
  const at = choices.indexOf(ev.target);
  if (ev.key === "ArrowUp" && at === 0 && search) return focusMenuTarget(search);
  const next = ev.key === "Home" ? 0 : ev.key === "End" ? choices.length - 1
    : ev.key === "ArrowDown" ? (at + 1) % choices.length
    : at <= 0 ? choices.length - 1 : at - 1;
  focusMenuTarget(choices[next]);
}

// The panel contains independent buttons and sometimes text fields or a
// slider. Keep Tab order and native editing keys intact.
function bindMenuKeys(view, pop, anchor) {
  if (pop.classList.contains("mais-note-picker")) return () => {};
  const doc = pop.ownerDocument;
  anchor.setAttribute("aria-expanded", "true");
  const rows = () => Array.from(pop.querySelectorAll(".mais-pop-item[tabindex='0']"))
    .filter(row => row.offsetHeight > 0);
  const onKey = ev => {
    if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey ||
        ev.isComposing || ev.keyCode === 229 || view.activePopoverEl !== pop) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      view.closePopover();
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
      return;
    }
    const search = pop.querySelector(".mais-pop-search");
    const atSearch = search && ev.target === search;
    if (atSearch && ev.key === "Enter") {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.repeat || !search.value.trim()) return;
      // Only an actual chat can be the default. Never choose a workspace,
      // a destructive action or a "new chat" button on a search keystroke.
      pop.querySelector(".mais-pop-item.is-suggested")?.click();
      return;
    }
    const move = ev.key === "ArrowDown" || ev.key === "ArrowUp";
    if (!move && (atSearch || (ev.key !== "Home" && ev.key !== "End"))) return;
    if (!atSearch && ev.target !== anchor && !ev.target.classList?.contains("mais-pop-item")) return;
    navigateChoices(ev, rows(), search);
  };
  pop.addEventListener("keydown", onKey);
  anchor.addEventListener("keydown", onKey);
  if (doc.activeElement === anchor && anchor.matches(":focus-visible")) {
    const target = pop.querySelector(".mais-pop-search, [role=slider]") ||
      pop.querySelector(".mais-pop-item.is-active") || rows()[0];
    focusMenuTarget(target);
  }
  return () => {
    pop.removeEventListener("keydown", onKey);
    anchor.removeEventListener("keydown", onKey);
    anchor.setAttribute("aria-expanded", "false");
  };
}

// Keep destructive actions out of the row button's keyboard event path.
// Confirmation lives in the same list entry and defaults to Cancel.
function addRemoveAction(view, group, title, onDelete, warning) {
  const label = tr("Delete chat", "删除对话");
  const del = view.createPopElement(group, "button", "mais-pop-del-btn");
  del.type = "button";
  del.title = label;
  del.setAttribute("aria-label", label + " · " + title);
  setIcon(del, "trash-2");
  del.addEventListener("click", () => {
    if (!group.isConnected || !view.activePopoverEl?.contains(group) || group.classList.contains("is-confirming")) return;
    const panel = view.createPopElement(group, "div", "mais-pop-confirm");
    const name = view.createPopElement(panel, "span", "mais-pop-item-title", title);
    name.title = title;
    if (warning) view.createPopElement(panel, "span", "mais-pop-item-sub", warning);
    const buttons = view.createPopElement(panel, "div", "mais-pop-confirm-actions");
    const cancel = view.createPopElement(buttons, "button", "mais-pop-tool-btn", tr("Cancel", "取消"));
    const remove = view.createPopElement(buttons, "button", "mais-pop-tool-btn is-remove", label);
    cancel.type = remove.type = "button";
    remove.setAttribute("aria-label", label + " · " + title);
    const reset = () => {
      group.classList.remove("is-confirming");
      panel.remove();
      focusMenuTarget(del);
    };
    cancel.addEventListener("click", reset);
    panel.addEventListener("keydown", ev => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        reset();
      } else if (ev.repeat && (ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
      }
    });
    remove.addEventListener("click", async ev => {
      const pop = view.activePopoverEl;
      if (ev.detail > 1 || !pop?.contains(panel) || view._closed || remove.disabled) return;
      remove.disabled = cancel.disabled = true;
      await onDelete();
      if (view.activePopoverEl === pop && pop.ownerDocument.activeElement === pop.ownerDocument.body) {
        focusMenuTarget(pop.querySelector(".mais-pop-search"));
      }
    });
    group.classList.add("is-confirming");
    focusMenuTarget(cancel);
  });
}

module.exports = { bindMenuKeys, focusMenuTarget, navigateChoices, markChoice, rememberChoice, addRemoveAction };
