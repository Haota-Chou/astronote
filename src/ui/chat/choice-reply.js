"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { answerSummary, mergeChoice, listedQuestion } = require("../../core/choice-text.js");

const drafts = new WeakMap();
const streamKeys = new WeakMap();

function forget(input) {
  drafts.get(input)?.reset?.();
  drafts.delete(input);
  input.removeEventListener("input",onInput);
}

function onInput(event) {
  const input = event.currentTarget;
  if (drafts.get(input)?.value !== input.value) forget(input);
}

function replyText(spec, text) {
  return spec.questions?.length > 1
    ? tr("My answers to the {0} questions are\n{1}", "针对以上 {0} 个问题，我的选择如下：\n{1}", spec.questions.length, text)
    : tr("For “{0}”, my choice is {1}", "针对「{0}」，我的选择是：{1}", spec.question, text);
}

function offerChoice(view, parent, conv, owner, spec, {summary="", active=()=>true, live=false}={}) {
  const input = view.inputEl;
  const holder = parent.createDiv({ cls:"mais-choice-reply" });
  const key = JSON.stringify(spec);
  const previous = drafts.get(input);
  // The final assistant message takes over the exact live draft. Adjacent
  // identical questions in later messages retain independent ownership.
  if (!live && previous?.live && previous.conv===conv && previous.key===key &&
      conv.messages.at(-2)===previous.owner && conv.messages.at(-1)===owner && owner.role==="assistant") {
    previous.owner=owner;
    previous.live=false;
  }
  const options = { draft:true };
  function edit(answer) {
    if (answer.skipped || !input || !holder.isConnected || view._closed || !active() ||
        view.inputEl !== input || view.getCurrentConversation() !== conv ||
        view._composerOwner && view._composerOwner !== conv) return;
    const selected = answerSummary(spec,answer);
    if (!selected) return;
    const prior = drafts.get(input);
    const next = !summary && conv.messages.at(-1) === owner ? selected : replyText(spec,selected);
    const value = mergeChoice(input.value,prior,next,prior?.conv===conv && prior.owner===owner && prior.key===key);
    const Event = input.ownerDocument.defaultView.Event;
    if (prior && prior.reset !== options.reset) forget(input);
    input.value = value.value;
    drafts.set(input,{...value, conv, owner, key, live, reset:options.reset, selection:answer.selected[0]});
    input.addEventListener("input",onInput);
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.focus({preventScroll:true});
    input.setSelectionRange(input.value.length,input.value.length);
  }
  function editor(mount) {
    const current = drafts.get(input);
    options.initial = current?.conv===conv && current?.owner===owner && current?.key===key && current.value===input.value;
    if (options.initial) options.selection = current.selection;
    const card = view.renderQuestionCardElement(mount,spec,edit,owner,options);
    if (options.initial) current.reset = options.reset;
    return card;
  }
  if (!summary) return editor(holder);
  // A history row is a disclosure, never the original submit handler.
  const row = holder.createEl("details",{cls:"mais-choice-history"});
  const toggle = row.createEl("summary",{cls:"mais-q-done"});
  setIcon(toggle.createSpan({cls:"mais-q-done-icon"}), "check-circle-2");
  const body = toggle.createDiv({cls:"mais-q-done-body"});
  body.createSpan({cls:"mais-q-done-q", text:spec.question || tr("Confirmed", "已确认")});
  body.createSpan({cls:"mais-q-done-pill", text:summary});
  toggle.createSpan({cls:"mais-choice-edit",text:tr("Choose again","改选")});
  setIcon(toggle.createSpan({cls:"mais-choice-expand"}),"chevron-down");
  row.addEventListener("toggle",() => {
    if (row.open && !row.querySelector(".mais-question-card")) editor(row);
  });
  return holder;
}

function renderLiveText(view, run, el, raw, render, spec) {
  const parsed = !run.questionCardEl && (spec ? {spec,introduction:raw} : listedQuestion(raw));
  const key = parsed ? JSON.stringify(parsed) : null;
  const old = el.nextElementSibling;
  if (old?.classList.contains("mais-choice-reply")) {
    if (parsed && streamKeys.get(old) === key) return;
    old.remove();
  }
  el.parentElement?.classList.toggle("has-choices",!!parsed);
  el.hidden = !!parsed && !parsed.introduction;
  void render(el,parsed ? parsed.introduction : raw);
  if (parsed && el.parentElement) {
    offerChoice(view,el.parentElement,run.conv,run.question,parsed.spec,{
      live:true,active:()=>view.getRunForConv(run.convId)===run
    });
    streamKeys.set(el.nextElementSibling,key);
  }
}

module.exports = { offerChoice, replyText, renderLiveText };
