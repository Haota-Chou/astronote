"use strict";

const { setIcon, Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { privateOutbound } = require("../../core/private-text.js");
const { answerSummary, listedQuestion } = require("../../core/choice-text.js");
const { offerChoice } = require("./choice-reply.js");
const { bindChoiceList } = require("./choice-list.js");
const chatQuestionsMethods = {
  createTraceBlock(container, iconName, summaryText, renderBodyFn) {
    const details = container.createEl("details", { cls: "mais-trace" });
    const summary = details.createEl("summary", { cls: "mais-trace-summary" });
    const caret = summary.createSpan({ cls: "mais-trace-caret" });
    setIcon(caret, "chevron-right");
    const icon = summary.createSpan({ cls: "mais-trace-icon" });
    setIcon(icon, iconName);
    summary.createSpan({ text: summaryText });
    const body = details.createDiv({ cls: "mais-trace-content" });
    renderBodyFn(body);
  },

  renderQuestionCardElement(parentEl, spec, onSubmit, draftKey = null, mode = {}) {
    const drafts = this._questionDrafts ||= new WeakMap();
    const source = mode.draft ? JSON.stringify(spec) : draftKey?.questionSpec || draftKey?.content || spec;
    const saved = draftKey && drafts.get(draftKey);
    const previous = saved?.source === source && (!mode.draft || mode.initial || spec.multi_select || spec.questions) ? saved : null;
    const rawList = Array.isArray(spec && spec.questions) && spec.questions.length > 0 ? spec.questions : [spec];
    const questionList = rawList.filter((q) => q && typeof q.question === "string" && Array.isArray(q.options));
    const isMultiGroup = questionList.length > 1;
    const freeText = !isMultiGroup && !questionList[0]?.options.length;
    const singleMulti = !isMultiGroup && !freeText && Boolean(questionList[0].multi_select);
    const card = parentEl.createDiv({
      cls: isMultiGroup ? "mais-question-card is-multi-group" : "mais-question-card",
      attr: { role: "group", tabindex: "-1", "aria-label": questionList[0]?.question || tr("Your reply", "你的回答") }
    });
    const quick = mode.draft && !isMultiGroup && !singleMulti && !freeText;
    if (!isMultiGroup && !singleMulti && !freeText) card.addClass("is-single");
    if (mode.draft) card.addClass("is-draft-choice");
    const head = card.createDiv({ cls: "mais-q-head" });
    const headLeft = head.createDiv({ cls: "mais-q-head-left" });
    setIcon(headLeft.createSpan({ cls: "mais-q-icon-pill" }),
      freeText ? "message-square" : singleMulti || isMultiGroup ? "list-checks" : "list");
    headLeft.createSpan({
      cls: "mais-q-badge",
      text: freeText ? tr("Your reply", "你的回答")
        : isMultiGroup ? tr("Questions: {0}", "共 {0} 题", questionList.length)
        : singleMulti ? tr("Select multiple", "多选") : tr("Choose one", "单选")
    });
    const hintPill = head.createSpan({ cls: "mais-q-hint-pill", attr: { role: "status" } });
    const noteFields = [];
    const selectionsByGroup = questionList.map((_, i) => new Set(previous?.groups[i]));
    const content = card.createDiv({ cls: "mais-q-content" });
    if (!isMultiGroup) {
      const title = content.createDiv({ cls:"mais-q-title" });
      const line = questionList[0]?.question || tr("Choose one to continue", "请选择一项以继续：");
      // Only adjust emphasis. Keep the exact wording and the submitted value.
      const q = quick ? line.search(/[?？]/u) : -1;
      const boundary = q > 0 ? Math.max(line.lastIndexOf("。",q),line.lastIndexOf(". ",q)) + 1 : 0;
      if (boundary) {
        title.createSpan({cls:"mais-q-lead",text:line.slice(0,boundary)});
        title.createSpan({text:line.slice(boundary,q+1)});
        if (q+1<line.length) title.createSpan({cls:"mais-q-lead",text:line.slice(q+1)});
      } else title.setText(line);
    }
    const optionsPane = content.createDiv({ cls: "mais-q-list" });
    const buttons = [];
    let customInput = null;
    let submitted = false;
    // Keep only the current message's in-memory reply. Live requests keep their
    // own DOM and never share a draft with an identical subsequent question.
    const remember = () => {
      if (!draftKey || submitted) return;
      drafts.set(draftKey, {
        source, groups: selectionsByGroup.map(group => Array.from(group)),
        note: customInput?.value || "", position
      });
    };
    const finishCard = (summaryText, payload) => {
      if (submitted) return;
      remember();
      if (mode.draft) {
        if (!payload.skipped) onSubmit?.(payload);
        return;
      }
      submitted = true;
      card.empty();
      card.addClass("is-answered");
      const doneRow = card.createDiv({ cls: "mais-q-done" });
      const dIcon = doneRow.createSpan({ cls: "mais-q-done-icon" });
      setIcon(dIcon, payload && payload.skipped ? "skip-forward" : "check-circle-2");
      const doneBody = doneRow.createDiv({ cls: "mais-q-done-body" });
      doneBody.createSpan({
        cls: "mais-q-done-q",
        text: isMultiGroup
          ? tr("Confirmed: {0}", "已完成 {0} 项确认", questionList.length)
          : (spec && spec.question) || tr("Confirm choices", "交互确认")
      });
      doneBody.createSpan({ cls: "mais-q-done-pill", text: summaryText });
      if (onSubmit) onSubmit(payload);
    };

    let submitBtn = null;
    const syncSubmitState = () => {
      const note = (customInput?.value || "").trim();
      const count = isMultiGroup
        ? selectionsByGroup.filter((s,i) => s.size > 0 || noteFields[i]?.value.trim()).length
        : selectionsByGroup[0]?.size || 0;
      if (!submitBtn) return;
      submitBtn.disabled = !count && !note;
      submitBtn.classList.toggle("is-ready", !submitBtn.disabled);
      const hint = mode.draft ? tr("Edit before sending","填入后可编辑") : freeText ? "" : isMultiGroup ? tr("Answered {0} / {1}", "已答 {0} / {1} 题", count, questionList.length)
        : singleMulti ? tr("Selected: {0}", "已选 {0} 项", count + " / " + questionList[0].options.length)
        : note ? tr("Click to send with note", "点选时一并提交补充") : tr("Click to submit", "点选即可提交");
      if (hintPill.textContent !== hint) hintPill.setText(hint);
      hintPill.classList.toggle("is-active", count > 0);
    };

    questionList.forEach((qItem, qIdx) => {
      const options = Array.isArray(qItem && qItem.options) ? qItem.options : [];
      const multi = Boolean(qItem && qItem.multi_select);
      const selectedSet = selectionsByGroup[qIdx];
      let hostWrap = optionsPane;

      if (isMultiGroup) {
        const groupEl = optionsPane.createDiv({ cls: "mais-q-group" });
        const gHead = groupEl.createDiv({ cls: "mais-q-group-head" });
        gHead.createSpan({ cls: "mais-q-group-idx", text: `Q${qIdx + 1}` });
        gHead.createDiv({ cls: "mais-q-group-title", text: qItem.question || tr("Question {0}", "问题 {0}", qIdx + 1) });
        if (multi) {
          gHead.createSpan({ cls: "mais-q-group-tag", text: tr("Multiple choices", "多选") });
        }
        hostWrap = groupEl;
      }

      if (isMultiGroup && mode.native) {
        const field=hostWrap.createEl("input",{cls:"mais-q-group-note",attr:{
          type:"text","aria-label":qItem.question,placeholder:tr("Your answer…","补充回答…")
        }});
        field.addEventListener("input",syncSubmitState);
        noteFields[qIdx]=field;
      }
      if (!options.length) return;
      const optsWrap = hostWrap.createDiv({ cls: "mais-q-opts", attr: { role: "group", "aria-label": qItem.question } });
      if (quick && mode.selection) selectedSet.add(mode.selection);
      const groupButtons = [];
      const toggle = multi || isMultiGroup || quick;
      const mark = (button, selected) => {
        if (selected) button.addClass("is-selected");
        else button.removeClass("is-selected");
        if (toggle) button.setAttribute?.("aria-pressed", String(selected));
        if (quick) {
          const indicator=button.querySelector?.(".mais-q-trail");
          if (indicator) setIcon(indicator,selected ? "check" : "arrow-down-left");
        }
      };

      function feedback(added) {
        hintPill.setText(added ? tr("Added to draft","已填入草稿") : tr("Click to fill reply","点选填入回复"));
        hintPill.classList.toggle("is-active",added);
      }
      if (quick) {
        feedback(!!selectedSet.size);
        mode.reset = () => {
          selectedSet.clear();
          for (const sibling of groupButtons) mark(sibling,false);
          feedback(false);
        };
      }

      options.forEach((opt, idx) => {
        const label = typeof opt === "string" ? opt : opt && opt.label ? String(opt.label) : tr("Option {0}", "选项 {0}", idx + 1);
        const desc = typeof opt === "object" && opt && opt.description ? String(opt.description) : "";
        const recommended = typeof opt === "object" && opt && Boolean(opt.recommended);

        const btn = optsWrap.createEl("button", {
          cls: `mais-q-opt${recommended ? " is-recommended" : ""}`,
          attr: { type: "button" }
        });
        btn.createSpan({ cls: "mais-q-num", text: String(idx + 1) });
        const textCol = btn.createDiv({ cls: "mais-q-opt-main" });
        const labelRow = textCol.createDiv({ cls: "mais-q-opt-label-row" });
        labelRow.createSpan({ cls: "mais-q-opt-label", text: label });
        if (recommended) {
          labelRow.createSpan({ cls: "mais-q-rec-badge", text: tr("Recommended", "推荐") });
        }
        if (desc) {
          textCol.createDiv({ cls: "mais-q-opt-desc", text: desc });
        }

        const trail = btn.createSpan({ cls: "mais-q-trail", attr: { "aria-hidden": "true" } });
        setIcon(trail, toggle ? "check" : "chevron-right");
        buttons.push(btn);
        groupButtons.push(btn);
        mark(btn, selectedSet.has(label));

        btn.addEventListener("click", () => {
          if (!isMultiGroup && !multi) {
            selectedSet.clear();
            selectedSet.add(label);
            if (quick) {
              for (const sibling of groupButtons) mark(sibling, sibling===btn);
              feedback(true);
            }
            doSubmit();
            return;
          }
          if (!multi) {
            selectedSet.clear();
            for (const sibling of groupButtons) mark(sibling, false);
            selectedSet.add(label);
          } else if (selectedSet.has(label)) {
            selectedSet.delete(label);
          } else {
            selectedSet.add(label);
          }
          mark(btn, selectedSet.has(label));
          syncSubmitState();
          remember();
        });
      });
    });

    const position = bindChoiceList(optionsPane, buttons, previous?.position);
    if (quick) return card;
    const footer = card.createDiv({ cls: "mais-q-footer" });
    const inputWrap = footer.createDiv({ cls: "mais-q-input-wrap" });
    const editIcon = inputWrap.createSpan({ cls: "mais-q-input-icon" });
    setIcon(editIcon, "edit-3");
    const inputHint = tr("Add your own answer (Enter to submit)…", "输入自定义补充或其它想法（Enter 提交）…");
    customInput = inputWrap.createEl("input", {
      cls: "mais-q-input",
      attr: {
        type: "text", placeholder: tr("Your answer…", "补充回答…"),
        "aria-label": inputHint, title: inputHint, "aria-keyshortcuts": "Enter"
      }
    });

    if (isMultiGroup && mode.native) inputWrap.remove();
    if (previous) customInput.value = previous.note;
    if (draftKey) remember();
    const actions = footer.createDiv({ cls: "mais-q-actions" });
    const skipBtn = actions.createEl("button", {
      cls: "mais-q-btn mais-q-btn-ghost",
      attr: { type: "button" },
      text: tr("Skip", "跳过")
    });
    if (mode.draft) skipBtn.hidden = true;
    skipBtn.addEventListener("click", () => {
      finishCard(tr("Skipped", "已跳过"), { skipped: true, selected: [], note: "" });
    });

    submitBtn = actions.createEl("button", {
      cls: "mais-q-btn mais-q-btn-primary",
      attr: { type: "button", disabled: "disabled" },
      text: mode.draft ? tr("Use reply","填入回复") : tr("Confirm", "确认提交")
    });
    function doSubmit() {
      const note = (customInput?.value || "").trim();
      let chosen = [];
      let summary = "";
      if (isMultiGroup) {
        chosen = questionList
          .map((_qItem, qIdx) => {
            const arr = Array.from(selectionsByGroup[qIdx]);
            const text = [arr.join("、"),noteFields[qIdx]?.value.trim()].filter(Boolean).join(" · ");
            return text ? `Q${qIdx+1}：${text}` : "";
          })
          .filter(Boolean);
        if (chosen.length === 0 && !note) return;
        summary = [...chosen, note].filter(Boolean).join("；");
      } else {
        chosen = Array.from(selectionsByGroup[0] || []);
        if (chosen.length === 0 && !note) return;
        summary = [chosen.length > 0 ? chosen.join("、") : "", note].filter(Boolean).join(" · ");
      }
      const answer = {skipped:false,selected:chosen,note};
      if (mode.native) {
        answer.groups = selectionsByGroup.map(selected=>Array.from(selected));
        answer.notes = noteFields.map(input=>input.value.trim());
      }
      finishCard(summary,answer);
    }
    submitBtn.addEventListener("click", doSubmit);
    customInput.addEventListener("input", () => {
      syncSubmitState();
      remember();
    });
    customInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229 && !ev.defaultPrevented) {
        ev.preventDefault();
        ev.stopPropagation?.();
        doSubmit();
      }
    });

    syncSubmitState();
    return card;
  },

  showAsyncChoice(run, choice, send) {
    const current = () => !this._closed && this.getRunForConv(run.convId) === run;
    if (!current()) return;
    const root = run.asyncChoicesEl ||= this.messagesEl.ownerDocument.createElement("div");
    root.classList.add("mais-async-choices");
    if (this.isViewingConv(run.convId,run.vendorId) && !root.isConnected) {
      this.messagesEl.appendChild(root);
    }
    const holder = root.createDiv();
    const card = this.renderQuestionCardElement(holder,choice.spec,async answer=>{
      let accepted=false;
      try { accepted = await send(answer); }
      catch (_) { /* A stopped or completed turn won't accept a steer. */ }
      if (!current()) return;
      if (!accepted) new Notice(tr("Delivery unconfirmed. Copy the text before closing.", "发送状态未确认，关闭前请复制原文。"));
      holder.empty();
      offerChoice(this,holder,run.conv,choice,choice.spec,{summary:choice.summary,active:current});
      this.messageScroll?.refresh();
    },choice,{native:true});
    card.addClass("is-live-question");
    this.messageScroll?.refresh();
  },

  promptUserQuestionCard(spec, setLiveStatus, runCtx = null, mode = {}) {
    // A form may encode its available answers in the field label.
    if (!mode.native && !spec.questions && !spec.options?.length) {
      const listed = listedQuestion(spec.question);
      if (listed && !listed.introduction) spec = listed.spec;
    }
    return new Promise((resolve, reject) => {
      if (setLiveStatus) setLiveStatus(tr("Waiting for your choice", "等待你的选择"));
      let settled = false;
      let cardEl = null;

      const rejectHandler = () => {
        if (settled) return;
        mode.signal?.removeEventListener("abort", rejectHandler);
        settled = true;
        if (runCtx) {
          if (runCtx.pendingQuestionReject === rejectHandler) runCtx.pendingQuestionReject = null;
          if (runCtx.questionCardEl === cardEl) runCtx.questionCardEl = null;
        } else {
          if (this.pendingQuestionReject === rejectHandler) this.pendingQuestionReject = null;
          if (this._activeQuestionCardEl === cardEl) this._activeQuestionCardEl = null;
        }
        if (cardEl && cardEl.isConnected) cardEl.remove();
        reject(new Error(tr("Run canceled", "已中止运行")));
      };

      if (mode.signal?.aborted) { rejectHandler(); return; }
      mode.signal?.addEventListener("abort",rejectHandler,{once:true});
      if (runCtx) {
        runCtx.pendingQuestionReject = rejectHandler;
      } else {
        this.pendingQuestionReject = rejectHandler;
      }

      const viewing = runCtx
        ? this.isViewingConv(runCtx.convId, runCtx.vendorId)
        : true;
      const mountHost = viewing && this.messagesEl ? this.messagesEl : activeDocument.createElement("div");

      cardEl = this.renderQuestionCardElement(mountHost, spec, (result) => {
        if (settled) return;
        mode.signal?.removeEventListener("abort", rejectHandler);
        settled = true;
        if (runCtx) {
          if (runCtx.pendingQuestionReject === rejectHandler) runCtx.pendingQuestionReject = null;
          if (runCtx.questionCardEl === cardEl) runCtx.questionCardEl = null;
        } else {
          if (this.pendingQuestionReject === rejectHandler) this.pendingQuestionReject = null;
          if (this._activeQuestionCardEl === cardEl) this._activeQuestionCardEl = null;
        }
        if (setLiveStatus) setLiveStatus(tr("Continuing with your selection…", "正在根据你的选择继续处理…"));
        const summary = result.skipped ? tr("Skipped","已跳过") : answerSummary(spec,result);
        if (runCtx && !mode.native && !privateOutbound(JSON.stringify([spec,summary]))) {
          (runCtx.choices ||= []).push({spec,summary});
        }
        try {runCtx?.onStudyDecision?.(spec,result);}catch (_) { /* Delivery of the actual decision takes priority. */ }
        resolve(result);
      }, null, mode);
      cardEl.classList.add("is-live-question");
      if (runCtx) {
        runCtx.questionCardEl = cardEl;
      } else {
        this._activeQuestionCardEl = cardEl;
      }
      if (viewing && this.messagesEl?.isConnected) {
        this.messageScroll?.refresh();
        this.syncHeaderSyncIndicators?.();
      }
    });
  }
};

module.exports = { chatQuestionsMethods };
