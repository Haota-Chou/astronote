"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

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

  renderQuestionCardElement(parentEl, spec, onSubmit, draftKey = null) {
    const drafts = this._questionDrafts ||= new WeakMap();
    const previous = draftKey && drafts.get(draftKey);
    const rawList = Array.isArray(spec && spec.questions) && spec.questions.length > 0 ? spec.questions : [spec];
    const questionList = rawList.filter((q) => q && typeof q.question === "string" && Array.isArray(q.options));
    const isMultiGroup = questionList.length > 1;
    const freeText = !isMultiGroup && !questionList[0]?.options.length;
    const singleMulti = Boolean(!isMultiGroup && !freeText && spec && spec.multi_select);
    const card = parentEl.createDiv({ cls: isMultiGroup ? "mais-question-card is-multi-group" : "mais-question-card" });

    const head = card.createDiv({ cls: "mais-q-head" });
    const headLeft = head.createDiv({ cls: "mais-q-head-left" });
    const qIconPill = headLeft.createSpan({ cls: "mais-q-icon-pill" });
    setIcon(qIconPill, isMultiGroup || singleMulti ? "list-checks" : "sparkles");
    headLeft.createSpan({
      cls: "mais-q-badge",
      text: freeText ? tr("Your answer…", "补充回答…") : isMultiGroup ? tr("Questions: {0}", "方案决策 · {0} 题", questionList.length) : singleMulti ? tr("Select multiple", "多选确认") : tr("Choose an option", "方案决策")
    });

    const hintPill = head.createSpan({
      cls: "mais-q-hint-pill",
      text: isMultiGroup ? tr("Answer each question, then confirm", "逐题选择 · 点确认提交") : singleMulti ? tr("Select one or more, then confirm", "可多选 · 点确认提交") : tr("Click to submit", "点选即可提交")
    });

    if (freeText) hintPill.hidden = true;
    const selectionsByGroup = questionList.map((_, i) => new Set(previous?.groups[i]));
    let submitted = false;
    const finishCard = (summaryText, payload) => {
      if (submitted) return;
      submitted = true;
      // The view can re-render while persistence or approval is pending.
      if (draftKey) drafts.set(draftKey, {
        groups: selectionsByGroup.map(group => Array.from(group)),
        note: customInput?.value || ""
      });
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

    let customInput = null;
    let submitBtn = null;
    const syncSubmitState = () => {
      const note = customInput ? (customInput.value || "").trim() : "";
      if (isMultiGroup) {
        const answeredCount = selectionsByGroup.filter((s) => s.size > 0).length;
        const ready = answeredCount > 0 || Boolean(note);
        if (submitBtn) {
          submitBtn.disabled = !ready;
          submitBtn.classList.toggle("is-ready", ready);
        }
        if (hintPill && hintPill.isConnected) {
          hintPill.setText(answeredCount > 0 ? tr("Answered {0} / {1}", "已答 {0} / {1} 题", answeredCount, questionList.length) : tr("Answer each question, then confirm", "逐题选择 · 点确认提交"));
          hintPill.classList.toggle("is-active", answeredCount > 0);
        }
      } else {
        const count = selectionsByGroup[0] ? selectionsByGroup[0].size : 0;
        const ready = count > 0 || Boolean(note);
        if (submitBtn) {
          submitBtn.disabled = !ready;
          submitBtn.classList.toggle("is-ready", ready);
        }
        if (singleMulti && hintPill && hintPill.isConnected) {
          hintPill.setText(count > 0 ? tr("Selected: {0}", "已选 {0} 项", count) : tr("Select one or more, then confirm", "可多选 · 点确认提交"));
          hintPill.classList.toggle("is-active", count > 0);
        } else if (!singleMulti && hintPill?.isConnected) {
          hintPill.setText(note ? tr("Click to send with note", "点选时一并提交补充") : tr("Click to submit", "点选即可提交"));
        }
      }
    };

    questionList.forEach((qItem, qIdx) => {
      const options = Array.isArray(qItem && qItem.options) ? qItem.options : [];
      const multi = Boolean(qItem && qItem.multi_select);
      const selectedSet = selectionsByGroup[qIdx];
      let hostWrap = card;

      if (isMultiGroup) {
        const groupEl = card.createDiv({ cls: "mais-q-group" });
        const gHead = groupEl.createDiv({ cls: "mais-q-group-head" });
        gHead.createSpan({ cls: "mais-q-group-idx", text: `Q${qIdx + 1}` });
        gHead.createDiv({ cls: "mais-q-group-title", text: qItem.question || tr("Question {0}", "问题 {0}", qIdx + 1) });
        if (multi) {
          gHead.createSpan({ cls: "mais-q-group-tag", text: tr("Multiple choices", "多选") });
        }
        hostWrap = groupEl;
      } else {
        card.createDiv({ cls: "mais-q-title", text: (qItem && qItem.question) || tr("Choose one to continue", "请选择一项以继续：") });
      }

      if (!options.length) return;
      const optsWrap = hostWrap.createDiv({ cls: "mais-q-opts" });
      const groupButtons = [];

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

        const trail = btn.createSpan({ cls: "mais-q-trail" });
        setIcon(trail, multi || isMultiGroup ? "check" : "chevron-right");
        groupButtons.push(btn);
        if (selectedSet.has(label)) btn.addClass("is-selected");

        btn.addEventListener("click", () => {
          if (!isMultiGroup && !multi) {
            selectedSet.clear();
            selectedSet.add(label);
            doSubmit();
            return;
          }
          if (!multi) {
            selectedSet.clear();
            for (const sibling of groupButtons) sibling.removeClass("is-selected");
            selectedSet.add(label);
            btn.addClass("is-selected");
          } else if (selectedSet.has(label)) {
            selectedSet.delete(label);
            btn.removeClass("is-selected");
          } else {
            selectedSet.add(label);
            btn.addClass("is-selected");
          }
          syncSubmitState();
        });
      });
    });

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

    if (previous) customInput.value = previous.note;
    const actions = footer.createDiv({ cls: "mais-q-actions" });
    const skipBtn = actions.createEl("button", {
      cls: "mais-q-btn mais-q-btn-ghost",
      attr: { type: "button" },
      text: tr("Skip", "跳过")
    });
    skipBtn.addEventListener("click", () => {
      finishCard(tr("Skipped", "已跳过"), { skipped: true, selected: [], note: "" });
    });

    submitBtn = actions.createEl("button", {
      cls: "mais-q-btn mais-q-btn-primary",
      attr: { type: "button", disabled: "disabled" },
      text: tr("Confirm", "确认提交")
    });
    const doSubmit = () => {
      const note = (customInput.value || "").trim();
      let chosen = [];
      let summary = "";
      if (isMultiGroup) {
        chosen = questionList
          .map((_qItem, qIdx) => {
            const arr = Array.from(selectionsByGroup[qIdx]);
            return arr.length > 0 ? `Q${qIdx + 1}：${arr.join("、")}` : "";
          })
          .filter(Boolean);
        if (chosen.length === 0 && !note) return;
        summary = [...chosen, note].filter(Boolean).join("；");
      } else {
        chosen = Array.from(selectionsByGroup[0] || []);
        if (chosen.length === 0 && !note) return;
        summary = [chosen.length > 0 ? chosen.join("、") : "", note].filter(Boolean).join(" · ");
      }
      finishCard(summary, { skipped: false, selected: chosen, note });
    };
    submitBtn.addEventListener("click", doSubmit);
    customInput.addEventListener("input", syncSubmitState);
    customInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        doSubmit();
      }
    });

    syncSubmitState();
    return card;
  },

  promptUserQuestionCard(spec, setLiveStatus, runCtx = null) {
    return new Promise((resolve, reject) => {
      if (setLiveStatus) setLiveStatus(tr("Waiting for your choice above…", "等待你在上方选项卡片中确认…"));
      let settled = false;
      let cardEl = null;

      const rejectHandler = () => {
        if (settled) return;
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
        settled = true;
        if (runCtx) {
          if (runCtx.pendingQuestionReject === rejectHandler) runCtx.pendingQuestionReject = null;
          if (runCtx.questionCardEl === cardEl) runCtx.questionCardEl = null;
        } else {
          if (this.pendingQuestionReject === rejectHandler) this.pendingQuestionReject = null;
          if (this._activeQuestionCardEl === cardEl) this._activeQuestionCardEl = null;
        }
        if (setLiveStatus) setLiveStatus(tr("Continuing with your selection…", "正在根据你的选择继续处理…"));
        try {runCtx?.onStudyDecision?.(spec,result);}catch (_) { /* Delivery of the actual decision takes priority. */ }
        resolve(result);
      });
      cardEl.classList.add("is-live-question");
      if (runCtx) {
        runCtx.questionCardEl = cardEl;
      } else {
        this._activeQuestionCardEl = cardEl;
      }
      if (viewing && this.messagesEl && this.messagesEl.isConnected) {
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      }
    });
  }
};

module.exports = { chatQuestionsMethods };
