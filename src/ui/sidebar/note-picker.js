"use strict";

const { Notice, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { noteAtCursor, noteMatches } = require("../../core/note-mentions.js");
const { indexNotes, notePickerContext, readNoteQuote } = require("../../application/note-quotes.js");

let pickerId = 0;

function tokenAt(input) {
  return noteAtCursor(input.value, input.selectionStart, input.selectionEnd);
}

function handleMentionInput(view, ev) {
  if (ev.isComposing) return;
  const picker = view._notePicker;
  if (picker?.inline) {
    picker.update(tokenAt(view.inputEl));
  } else if (ev.inputType === "insertText" && ev.data === "@") {
    const token = tokenAt(view.inputEl);
    if (token) openNotePicker(view, token);
  }
}

function mountNotePicker(view, outer, inline) {
  const el = (parent, tag, cls, text) => view.createPopElement(parent, tag, cls, text);
  const heading = tr("Quote a vault note", "引用库内笔记");
  const head = el(outer, "div", "mais-mention-head");
  setIcon(el(head, "span", "mais-mention-mark"), inline ? "files" : "search");
  let field = view.inputEl;
  if (inline) el(head, "span", "mais-mention-title", heading);
  else {
    field = el(head, "input", "mais-mention-search");
    field.type = "text";
    field.spellcheck = false;
    field.placeholder = tr("Search by name, path or alias", "搜索笔记名、路径或别名");
    field.setAttribute("aria-label", field.placeholder);
    field.setAttribute("role", "combobox");
    field.setAttribute("aria-expanded", "true");
  }
  const esc = el(head, "button", "mais-mention-dismiss", "Esc");
  esc.type = "button";
  esc.tabIndex = -1;
  esc.setAttribute("aria-label", tr("Cancel", "取消"));
  const list = el(outer, "div", "mais-mention-list");
  list.id = "mais-candidates-" + ++pickerId;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", heading);
  const status = el(outer, "div", "mais-mention-empty", tr("Searching…", "搜索中…"));
  status.setAttribute("role", "status");
  const hint = el(outer, "div", "mais-mention-hint",
    tr("Up to 6,000 characters. Sent quotes stay in this chat.", "引用前 6,000 字，发送后保存在会话里"));
  hint.id = list.id + "-hint";
  const previous = new Map(["aria-controls", "aria-describedby", "aria-autocomplete", "aria-activedescendant"]
    .map(attr => [attr, field.getAttribute(attr)]));
  field.setAttribute("aria-controls", list.id);
  field.setAttribute("aria-describedby", [previous.get("aria-describedby"), hint.id].filter(Boolean).join(" "));
  field.setAttribute("aria-autocomplete", "list");
  return { el, esc, field, list, status, previous };
}

function openNotePicker(view, token = null) {
  const input = view.inputEl;
  const inline = Boolean(token);
  const sameContext = notePickerContext(view);
  const close = (focus = false) => {
    if (view._notePicker !== picker) return;
    view.closePopover({ immediate: true });
    if (focus && input.isConnected && !view._closed) input.focus({ preventScroll: true });
  };
  const picker = { inline };
  view.openPopover(input, {
    verticalAnchorEl: view.composerCardEl, placement: "top", align: "center", matchAnchorWidth: true,
    maxMatchWidth: 436, maxHeight: 322, boundsEl: view.rootEl || view.contentEl,
    popoverClass: "mais-note-picker", onClose: () => picker.dispose?.()
  }, (pop, reposition) => {
    view._notePicker = picker;
    const { el, esc, field, list, status, previous } = mountNotePicker(view, pop, inline);
    let notes, firstPage, rows = [], cursor = -1, reading = false, composing = false;
    const current = () => view._notePicker === picker && sameContext();
    const validToken = () => {
      if (!inline) return true;
      const here = tokenAt(input);
      return here?.start === token.start && here.end === token.end && here.query === token.query;
    };

    const choose = async note => {
      if (reading || !note) return;
      if (!current() || !validToken()) return close();
      reading = true;
      list.setAttribute("aria-busy", "true");
      let quote;
      try { quote = await readNoteQuote(view, note, current); }
      catch (_) { /* Keep the draft intact if a file vanished. */ }
      if (!current() || !validToken()) return close();
      close(true);
      if (!quote) return new Notice(tr("Source unavailable", "来源不可用"));
      if (inline) {
        input.setRangeText("", token.start, token.end, "end");
        view.resetInputHistoryNav();
      }
      view.addQuoteAttachment(quote);
    };

    const highlight = (index, scroll) => {
      if (!rows.length || cursor === index) return;
      list.children[cursor]?.setAttribute("aria-selected", "false");
      const row = list.children[index];
      row.setAttribute("aria-selected", "true");
      field.setAttribute("aria-activedescendant", row.id);
      if (scroll) row.scrollIntoView({ block: "nearest", inline: "nearest" });
      cursor = index;
    };

    const draw = () => {
      if (!current()) return close();
      const query = inline ? token.query : field.value;
      const page = notes || (!query && firstPage);
      const next = page ? noteMatches(page, query) : [];
      if (rows.length && rows.length === next.length && rows.every((n, i) => n === next[i]) && !query) return;
      rows = next;
      cursor = -1;
      list.replaceChildren();
      list.scrollTop = 0;
      field.removeAttribute("aria-activedescendant");
      status.hidden = rows.length > 0;
      status.textContent = rows.length ? "" : !page ? tr("Searching…", "搜索中…") : tr("No matching notes", "没有匹配的笔记");
      const q = query.trim().normalize("NFKC").toLowerCase();
      for (const [i, note] of rows.entries()) {
        const row = el(list, "div", "mais-mention-item");
        row.id = list.id + "-" + i;
        row.title = note.path;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        setIcon(el(row, "span", "mais-mention-icon"), "file-text");
        const text = el(row, "span", "mais-mention-label");
        el(text, "span", "mais-mention-name", note.title);
        const alias = q && !note.full.includes(q) && note.aliases.find((_, j) => note.labels[j].includes(q));
        const detail = [alias, note.folder].filter(Boolean).join(" · ");
        if (detail) el(text, "span", "mais-mention-detail", detail);
        setIcon(el(row, "span", "mais-mention-enter"), "corner-down-left");
        row.addEventListener("mousemove", ev => {
          if (!reading && (ev.movementX || ev.movementY)) highlight(i, false);
        });
        row.addEventListener("click", () => choose(note));
      }
      highlight(0, false);
      reposition();
    };

    picker.update = next => {
      if (reading || !current() || (inline && (!next || next.start !== token.start))) return close();
      token = next;
      draw();
    };
    picker.keydown = ev => {
      if (composing || ev.isComposing || ev.keyCode === 229) {
        ev.stopPropagation();
        return true;
      }
      const key = ev.key;
      if (key !== "Escape" && (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey)) {
        if (key === "Enter" || key === "Tab" || key.startsWith("Arrow")) close();
        return false;
      }
      if (!["Escape", "ArrowUp", "ArrowDown", "Tab", "Enter"].includes(key)) {
        if (inline && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) close();
        return false;
      }
      ev.preventDefault();
      ev.stopPropagation();
      if (key === "Escape") close(true);
      else if (!current() || !validToken()) close();
      else if (key === "Tab" || key === "Enter") {
        if (rows.length) void choose(rows[cursor]);
        else if (key === "Tab") close(true);
      } else if (rows.length && !reading) {
        highlight((cursor + (key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length, true);
      }
      return true;
    };
    const blur = ev => {
      if (!pop.contains(ev.relatedTarget)) close();
    };
    const changed = () => {
      if (!composing && !validToken()) close();
    };
    const composingStarted = () => { composing = true; };
    const composed = () => {
      composing = false;
      picker.update(inline ? tokenAt(input) : null);
    };
    field.addEventListener("compositionstart", composingStarted);
    field.addEventListener("blur", blur);
    field.addEventListener("compositionend", composed);
    if (inline) field.addEventListener("selectionchange", changed);
    else {
      field.addEventListener("input", ev => { if (!ev.isComposing) picker.update(null); });
      field.addEventListener("keydown", picker.keydown);
      field.focus({ preventScroll: true });
    }
    pop.addEventListener("mousedown", ev => { if (ev.target !== field) ev.preventDefault(); });
    esc.addEventListener("click", () => close(true));
    picker.dispose = () => {
      view._notePicker = null;
      field.removeEventListener("blur", blur);
      field.removeEventListener("compositionstart", composingStarted);
      field.removeEventListener("compositionend", composed);
      field.removeEventListener("selectionchange", changed);
      for (const [attr, value] of previous) {
        if (value === null) field.removeAttribute(attr);
        else field.setAttribute(attr, value);
      }
    };
    indexNotes(view, () => !current(), recent => {
      firstPage = recent;
      draw();
    }).then(result => {
      notes = result;
      draw();
    }, () => {
      if (!current()) return close();
      status.textContent = tr("Source unavailable", "来源不可用");
      reposition();
    });
  });
}

module.exports = { handleMentionInput, openNotePicker };
