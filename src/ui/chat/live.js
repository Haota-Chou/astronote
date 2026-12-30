"use strict";

const { tr } = require("../../i18n/index.js");
const { setIcon } = require("obsidian");
const { getLiveStepKindIcon } = require("../../core/tools/format.js");
const { renderPlainChatText } = require("./text.js");

function detachedHost(container) {
  const owner = container?.ownerDocument;
  return (typeof owner?.createElement === "function" ? owner : activeDocument).createElement("div");
}

function openTurnDisplay(view, run, started) {
  const visible = () => view.isViewingConv(run.conv.id, run.vendorId);
  const controller = view.createLiveExecutionController(view.messagesEl, started, { detached: !visible() });
  const host = detachedHost(view.messagesEl);
  const stream = host.createDiv({ cls: "mais-msg-assistant mais-live-stream is-hidden" });
  const body = stream.createDiv({ cls: "mais-msg-body mais-live-stream-body" });
  return {
    controller, stream, visible,
    catalog: () => view.codexModels,
    telemetry: usage => view.updateTelemetryDisplay(usage),
    render(text, spec) {
      if (!text && !spec) {
        stream.classList.add("is-hidden");
        return;
      }
      stream.classList.remove("is-hidden");
      view.renderLiveChoice(run, body, text, renderPlainChatText, spec);
      if (stream.isConnected) view.messageScroll?.refresh();
    }
  };
}

const chatLiveMethods = {
  createLiveExecutionController(messagesContainer, turnStartMs = Date.now(), { detached = false } = {}) {
    const hostEl = messagesContainer || this.messagesEl;
    const scratchHost = detachedHost(hostEl);
    const panelEl = scratchHost.createDiv({ cls: "mais-live-exec is-open" });
    if (!detached && hostEl) {
      hostEl.appendChild(panelEl);
    }

    const headBtn = panelEl.createEl("button", {
      cls: "mais-live-exec-head",
      attr: { type: "button", "aria-expanded": "true" }
    });
    const dotEl = headBtn.createSpan({ cls: "mais-live-dot" });
    const statusEl = headBtn.createSpan({ cls: "mais-live-exec-status", text: tr("Thinking…", "正在思考并处理…") });
    const metaEl = headBtn.createSpan({ cls: "mais-live-exec-meta", text: tr("0 steps · 0.0s", "0 步 · 0.0s") });
    const caretEl = headBtn.createSpan({ cls: "mais-live-exec-caret" });
    setIcon(caretEl, "chevron-down");

    const bodyEl = panelEl.createDiv({ cls: "mais-live-exec-body" });

    const planList = bodyEl.createDiv({cls:"mais-plan-list is-hidden",attr:{role:"list"}});
    let plan = null;
    const thinkWrap = bodyEl.createDiv({ cls: "mais-live-think is-hidden" });
    const thinkHead = thinkWrap.createDiv({ cls: "mais-live-think-head" });
    const thinkIcon = thinkHead.createSpan({ cls: "mais-live-think-icon" });
    setIcon(thinkIcon, "brain");
    thinkHead.createSpan({ text: tr("Reasoning", "思考过程") });
    const thinkTextEl = thinkWrap.createDiv({ cls: "mais-live-think-text" });

    const stepsWrap = bodyEl.createDiv({ cls: "mais-live-steps is-hidden" });

    // An empty timeline has no disclosure target. Keep the live text in
    // the transcript and expose the expander only when details arrive.
    panelEl.classList.add("is-summary");
    headBtn.disabled=true;
    headBtn.setAttribute("aria-expanded","false");
    const showTimeline=()=>{
      if (!headBtn.disabled) return;
      panelEl.classList.remove("is-summary");
      headBtn.disabled=false;
      headBtn.setAttribute("aria-expanded",String(panelEl.classList.contains("is-open")));
    };
    headBtn.addEventListener("click", () => {
      const nextOpen = !panelEl.classList.contains("is-open");
      panelEl.classList.toggle("is-open", nextOpen);
      headBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
      if (plan) syncHeading();
    });

    const stepMap = new Map();
    const stepOrder = [];
    let reasoningText = "";
    let thinkFlushTimer = null;
    let lastStatusText = tr("Thinking…", "正在思考并处理…");
    let stepSeq = 0;
    let pausedAt = 0;

    const syncHeading = ()=>{
      const compact = plan && !panelEl.classList.contains("is-open");
      statusEl.setText(pausedAt ? tr("Paused","已暂停") : compact && plan.current ? plan.current : lastStatusText);
      statusEl.title = statusEl.textContent;
    };

    const syncMeta = (nowMs = Date.now()) => {
      if (plan) return;
      const totalSec = Math.max(0, (nowMs - turnStartMs) / 1000).toFixed(1);
      const count = stepOrder.length;
      metaEl.setText(count > 0 ? tr("Steps: {0} · {1}s", "{0} 步 · {1}s", count, totalSec) : `${totalSec}s`);
    };

    const renderStepStateIcon = (step) => {
      if (!step || !step.stateEl) return;
      step.stateEl.empty();
      if (step.status === "running") {
        step.stateEl.createSpan({ cls: "mais-live-step-spinner" });
      } else if (step.status === "error") {
        setIcon(step.stateEl, "x");
      } else {
        setIcon(step.stateEl, "check");
      }
    };

    const upsertStep = ({ id, kind = "tool", title = "", detail = "", outputPreview = "", status = "running" } = {}) => {
      const key = String(id || `step-${++stepSeq}`);
      let step = stepMap.get(key);
      const nowMs = Date.now();
      if (!step) {
        showTimeline();
        stepsWrap.classList.remove("is-hidden");
        const rowEl = stepsWrap.createDiv({
          cls: "mais-live-step",
          attr: { "data-status": status }
        });
        const stateEl = rowEl.createSpan({ cls: "mais-live-step-state" });
        const iconEl = rowEl.createSpan({ cls: "mais-live-step-icon" });
        setIcon(iconEl, getLiveStepKindIcon(kind));
        const mainEl = rowEl.createDiv({ cls: "mais-live-step-main" });
        const topEl = mainEl.createDiv({ cls: "mais-live-step-top" });
        const titleEl = topEl.createSpan({ cls: "mais-live-step-title", text: title || tr("Steps", "执行步骤") });
        const timeEl = topEl.createSpan({ cls: "mais-live-step-time", text: status === "running" ? "0.0s" : "" });
        const detailEl = mainEl.createDiv({ cls: "mais-live-step-detail is-hidden" });
        const previewEl = mainEl.createDiv({ cls: "mais-live-step-preview is-hidden" });

        step = {
          id: key,
          kind,
          status,
          startedAt: nowMs,
          endedAt: status === "running" ? 0 : nowMs,
          rowEl,
          stateEl,
          iconEl,
          titleEl,
          timeEl,
          detailEl,
          previewEl
        };
        stepMap.set(key, step);
        stepOrder.push(step);
        renderStepStateIcon(step);
      } else {
        if (title) step.titleEl.setText(title);
        if (kind && kind !== step.kind) {
          step.kind = kind;
          step.iconEl.empty();
          setIcon(step.iconEl, getLiveStepKindIcon(kind));
        }
        if (status && status !== step.status) {
          step.status = status;
          step.rowEl.setAttribute("data-status", status);
          if (status !== "running" && !step.endedAt) {
            step.endedAt = nowMs;
            const dur = Math.max(0.1, (step.endedAt - step.startedAt) / 1000).toFixed(1);
            step.timeEl.setText(`${dur}s`);
          }
          renderStepStateIcon(step);
        }
      }

      if (detail) {
        const cleanDetail = String(detail).replace(/\s+/g, " ").trim();
        step.detailEl.setText(cleanDetail);
        step.detailEl.setAttr("title", cleanDetail);
        step.detailEl.classList.remove("is-hidden");
      }
      if (outputPreview) {
        const cleanPreview = String(outputPreview).replace(/\s+/g, " ").trim();
        step.previewEl.setText(cleanPreview);
        step.previewEl.setAttr("title", cleanPreview);
        step.previewEl.classList.remove("is-hidden");
      }

      if (stepsWrap.isConnected) {
        stepsWrap.scrollTop = stepsWrap.scrollHeight;
      }
      syncMeta(nowMs);
      if (panelEl.isConnected) this.messageScroll?.refresh();
      return step;
    };

    const flushReasoning = () => {
      thinkFlushTimer = null;
      const trimmed = reasoningText.trim();
      if (!trimmed) return;
      const wasNearBottom =
        thinkTextEl.isConnected &&
        thinkTextEl.scrollHeight - thinkTextEl.scrollTop - thinkTextEl.clientHeight < 48;
      thinkWrap.classList.remove("is-hidden");
      const clipped = trimmed.length > 4000 ? `...${trimmed.slice(-4000)}` : trimmed;
      thinkTextEl.setText(clipped);
      if (wasNearBottom && thinkTextEl.isConnected) {
        thinkTextEl.scrollTop = thinkTextEl.scrollHeight;
      }
      if (panelEl.isConnected) this.messageScroll?.refresh();
    };

    const finishStep = (id, { status = "done", title = "", detail = "", outputPreview = "" } = {}) => {
      const key = String(id || "");
      const existing = stepMap.get(key);
      if (!existing && !title && !detail) return;
      upsertStep({
        id: key || `step-${++stepSeq}`,
        kind: existing ? existing.kind : "tool",
        title: title || (existing ? existing.titleEl.getText() : tr("Steps", "执行步骤")),
        detail,
        outputPreview,
        status
      });
    };

    const finishAllRunning = (status = "done") => {
      const nowMs = Date.now();
      for (const step of stepOrder) {
        if (step.status === "running") {
          step.status = status;
          step.endedAt = nowMs;
          step.rowEl.setAttribute("data-status", status);
          const dur = Math.max(0.1, (step.endedAt - step.startedAt) / 1000).toFixed(1);
          step.timeEl.setText(`${dur}s`);
          renderStepStateIcon(step);
        }
      }
      syncMeta(nowMs);
    };

    return {
      el: panelEl,
      progress() {
        const completed = stepOrder.filter(step => step.status === "done");
        return { completed: completed.length, last: completed.at(-1)?.kind };
      },
      setPaused(paused) {
        if (paused === Boolean(pausedAt)) return;
        if (paused) pausedAt = Date.now();
        else {
          const delay = Date.now() - pausedAt;
          turnStartMs += delay;
          for (const step of stepOrder) if (step.status === "running") step.startedAt += delay;
          pausedAt = 0;
        }
        panelEl.classList.toggle("is-paused", paused);
        syncHeading();
      },
      setStatus(text) {
        const clean = String(text || "").trim();
        if (!clean || clean === lastStatusText) return;
        lastStatusText = clean;
        syncHeading();
      },
      setPlan:next=>{
        if (!next && !plan) return;
        plan = next;
        planList.empty();
        planList.classList.toggle("is-hidden",!plan);
        panelEl.classList.toggle("has-plan",!!plan);
        if (plan) {
          if (headBtn.disabled) panelEl.classList.remove("is-open");
          showTimeline();
          const count=plan.done+" / "+plan.rows.length;
          metaEl.setText(tr("Plan · {0}","计划 · {0}",count));
          for (const item of plan.rows) {
            const row=planList.createDiv({cls:"mais-plan-step",attr:{role:"listitem","data-status":item.status}});
            const done=item.status==="completed", active=item.status==="running";
            const icon=row.createSpan({attr:{role:"img","aria-label":done ? tr("Done","已完成")
              : active ? tr("Running","运行中") : tr("Pending","待处理")}});
            setIcon(icon,done ? "check" : active ? "circle-dot" : "circle");
            row.createSpan({text:item.text});
          }
        } else {
          if (!reasoningText && !stepOrder.length) {
            panelEl.classList.add("is-open","is-summary");
            headBtn.disabled=true;
            headBtn.setAttribute("aria-expanded","false");
          }
          syncMeta();
        }
        syncHeading();
        if (panelEl.isConnected) this.messageScroll?.refresh();
      },
      startStep(spec = {}) {
        return upsertStep({ ...spec, status: "running" });
      },
      updateStep(id, patch = {}) {
        const existing = stepMap.get(String(id || ""));
        if (!existing) return;
        upsertStep({ id: existing.id, status: existing.status, ...patch });
      },
      finishStep,
      finishAllRunning,
      addStep(spec = {}) {
        return upsertStep({ ...spec, status: spec.status || "done" });
      },
      appendReasoning(delta, { replace = false } = {}) {
        const next = String(delta || "");
        if (!next) return;
        showTimeline();
        reasoningText = replace ? next : reasoningText + next;
        if (!thinkFlushTimer) {
          thinkFlushTimer = window.setTimeout(flushReasoning, 65);
        }
      },
      tick(nowMs = Date.now()) {
        if (pausedAt) return;
        for (const step of stepOrder) {
          if (step.status === "running" && step.timeEl) {
            const sec = Math.max(0, (nowMs - step.startedAt) / 1000).toFixed(1);
            step.timeEl.setText(`${sec}s`);
          }
        }
        syncMeta(nowMs);
      },
      markAborted() {
        panelEl.classList.add("is-aborted");
        dotEl.classList.add("is-stopped");
        statusEl.setText(tr("Stopped by user", "已手动停止"));
        finishAllRunning("error");
      },
      getSnapshot() {
        const items = [];
        for (const s of stepOrder) {
          if (s.id === "live-question") continue;
          const t = s.titleEl ? s.titleEl.getText() : "";
          const d = s.detailEl && !s.detailEl.classList.contains("is-hidden") ? s.detailEl.getText() : "";
          if (t || d) items.push(d ? `${t}: ${d}` : t);
        }
        return {
          reasoning: reasoningText.trim(),
          toolTrace: items
        };
      },
      destroy() {
        if (thinkFlushTimer) {
          window.clearTimeout(thinkFlushTimer);
          thinkFlushTimer = null;
        }
        flushReasoning();
      }
    };
  }
};

module.exports = { chatLiveMethods, openTurnDisplay };
