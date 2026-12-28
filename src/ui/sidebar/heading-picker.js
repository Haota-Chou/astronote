"use strict";

const { tr } = require("../../i18n/index.js");
const { exactNote, noteMatches } = require("../../core/note-mentions.js");
const { headingSections, matchingSections } = require("../../core/sections.js");
const { activeSectionNote, noteHeadings } = require("../../application/note-quotes.js");

// This state belongs only to the open picker. Resolving # reads the heading
// index; the only path to a note body is an explicit choice in note-picker.
function sectionPicker(view, controls, inline) {
  const { sections, title, heading, list } = controls;
  let locked = null, base = "", choosing = false;
  const select = note => { locked = note; };
  const button = note => {
    sections.hidden = !choosing && (!note || !noteHeadings(view, note).length);
    const label = choosing ? tr("Back to notes", "返回笔记列表") : tr("Choose a heading", "选择小节");
    sections.title = label;
    sections.setAttribute("aria-label", label);
    sections.textContent = choosing ? "←" : "# " + tr("Section", "小节");
  };
  const lookup = (notes, query) => {
    const split = query.indexOf("#");
    const name = split < 0 ? query : query.slice(0, split);
    choosing = split >= 0;
    if (!choosing || name !== base) locked = null;
    base = name;
    let rows = [];
    if (!choosing) {
      rows = notes ? noteMatches(notes, name, 32, inline) : [];
    } else if (notes || locked) {
      if (!locked) {
        const active = activeSectionNote(view);
        if (!name) locked = active && { ...active, activeOnly: true };
        else {
          rows = noteMatches(notes, name, 32, inline);
          if (active && !rows.some(n => n.file === active.file)) rows = noteMatches([...rows, active], name, 32, inline);
          locked = exactNote(rows, name);
        }
      }
      if (locked) {
        const all = headingSections(noteHeadings(view, locked), locked.file.stat);
        rows = matchingSections(all, query.slice(split + 1)).map(section => ({ ...locked, section }));
      }
    }
    const caption = locked ? locked.title : heading;
    if (title) {
      title.textContent = caption;
      title.title = locked?.path || "";
    }
    list.setAttribute("aria-label", caption);
    button(rows[0]);
    return {
      rows,
      empty: locked || (choosing && !name) ? tr("No matching headings", "没有匹配的小节") :
        tr("No matching notes", "没有匹配的笔记")
    };
  };
  return { select, lookup, button, get choosing() { return choosing; }, get base() { return base; } };
}

module.exports = { sectionPicker };
