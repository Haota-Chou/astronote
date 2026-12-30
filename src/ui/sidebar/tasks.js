"use strict";

const { conversationTitle, tr } = require("../../i18n/index.js");
const {
  backgroundTask, canBackground, canPause, checkpointFor, continueCheckpoint, dismissCheckpoint,
  pauseTask, pendingChoice, resumeTask, taskSteps
} = require("../../application/execution/tasks.js");
const { astralButton } = require("../shared/controls.js");

function action(row, kind, icon, label, handler, tooltip = "", iconOnly = false) {
  const button = astralButton(row, label, icon, handler, "mais-task-action mais-task-" + kind, iconOnly);
  if (tooltip) {
    button.title = tooltip;
    button.setAttribute("aria-label", tooltip);
  }
  return button;
}

function decisionLabel(run, confirming = false) {
  if (!run || !pendingChoice(run)) return "";
  if (run.approvalModal || run.browser?.confirming || (run.nativeChoice && confirming)) {
    return tr("Awaiting approval", "等待授权");
  }
  return tr("Waiting for your choice", "等待你的选择");
}

function status(run, confirming) {
  const waiting = decisionLabel(run, confirming);
  if (waiting) return waiting;
  if (run.task.gate) return run.task.paused ? tr("Paused", "已暂停") : tr("Pausing…", "等待暂停…");
  return tr("Running", "运行中");
}

function formatProgress(run) {
  const elapsed = Math.floor(Math.max(0, (run.task.pausedAt || Date.now()) - run.task.startedAt) / 1000);
  const time = Math.floor(elapsed / 60) + ":" + String(elapsed % 60).padStart(2,"0");
  const count=taskSteps(run);
  return count ? tr("{0} steps done", "已完成 {0} 步", count) + " · " + time : time;
}

function appendActive(view, row, run) {
  row.classList.add("is-current");
  const info = row.createDiv({ cls: "mais-task-info" });
  const waiting = decisionLabel(run, view._actionPending);
  row.classList.toggle("is-waiting", !!waiting);
  const label = info.createSpan({ cls: "mais-task-status", attr: { role: "status" } });
  if (waiting && run.questionCardEl && !run.approvalModal && !view._actionPending) {
    const go = label.createEl("button", {
      cls: "mais-task-show", text: waiting,
      attr: { type: "button", title: tr("Jump to question", "回到问题") }
    });
    go.addEventListener("click", async () => {
      const card = run.questionCardEl;
      if (!go.isConnected || !card?.isConnected || view.getActiveConvRun() !== run ||
          view._actionPending || run.approvalModal) return;
      await view.messageScroll?.latest();
      if (card.isConnected && run.questionCardEl === card && go.ownerDocument.activeElement === go) {
        card.focus({ preventScroll: true });
      }
    });
  } else {
    label.setText(status(run, view._actionPending));
  }
  const progress = info.createSpan({ cls: "mais-task-progress" });
  const update = () => {
    progress.setText(formatProgress(run));
    info.title = label.textContent + " · " + progress.textContent;
  };
  if (run.task.gate) {
    action(row, "resume", "play", tr("Resume", "继续"), () => view.resumeTask(run));
  } else if (canPause(run)) {
    const help = run.task.cli
      ? tr("Stop this CLI and save a checkpoint for read-only continuation.", "停止本次 CLI，保存检查点供只读续作。")
      : tr("Pause after the current request or tool finishes.", "当前请求或工具结束后暂停。");
    action(row, "pause", "pause", tr("Pause", "暂停"), () => view.pauseTask(run), help);
  }
  if (canBackground(run)) {
    action(row, "background", "panels-top-left", tr("Background", "转后台"), () => view.backgroundTask(run),
      tr("Keep running in this sidebar and open a new chat.", "在本侧栏后台执行，并打开新对话。"));
  }
  return update;
}

function appendCheckpoint(view, row, conv, mark) {
  row.classList.add("is-checkpoint");
  const info = row.createDiv({ cls: "mais-task-info" });
  info.createSpan({ cls: "mais-task-status", text: tr("Checkpoint", "检查点") });
  info.createSpan({ cls: "mais-task-progress", text: tr("{0} steps done", "已完成 {0} 步", mark.steps) });
  info.title = [new Date(mark.at).toLocaleString(), mark.last].filter(Boolean).join(" · ");
  action(row, "continue", "play", tr("Resume read-only", "只读续作"), () => view.continueCheckpoint(conv, mark),
    tr("Send a read-only follow-up. Reattach materials if needed. No tools or approvals are replayed.", "发送只读续作请求。如需附件请重新添加。不会重放工具或审批。"));
  action(row, "discard", "x", tr("Dismiss checkpoint", "移除检查点"), () => dismissCheckpoint(view,conv,mark), "", true);
}

function appendBackground(view, row, conv, run, vendorId) {
  const open = () => {
    const settings = view.plugin.settings;
    if (settings.activeVendor !== vendorId || !settings.conversationsByVendor[vendorId]?.includes(conv)) return;
    return view.selectConversation("local:" + conv.id);
  };
  const title = conversationTitle(conv);
  const link = action(row, "open", run ? "corner-up-left" : "message-square", title, open);
  const progress = row.createSpan({ cls: "mais-task-progress" });
  return () => {
    const label = run ? status(run) + " · " + formatProgress(run) : tr("View reply", "查看回复");
    link.title = title + " · " + label;
    link.setAttribute("aria-label", link.title);
    progress.setText(label);
  };
}

const sidebarTaskMethods = {
  pauseTask(run) { return pauseTask(this,run); },
  resumeTask(run) { return resumeTask(this,run); },
  backgroundTask(run) { return backgroundTask(this,run); },
  continueCheckpoint(conv, mark) { return continueCheckpoint(this,conv,mark); },

  refreshTaskTray() {
    const tray = this.taskTrayEl;
    if (!tray || this._closed) return;
    const conv = this.getCurrentConversation(), settings = this.plugin.settings, vendor = settings.activeVendor;
    const active = this.getRunForConv(conv.id);
    const mark = !this.isConvBusy(conv.id) && checkpointFor(conv);
    const pending = this._backgroundTasks;
    pending?.delete(conv);
    const others = new Map();
    for (const run of this.activeRunsByConv.values()) {
      if (run.conv !== conv && run.vendorId === vendor && run.task) others.set(run.conv,run);
    }
    for (const [item,id] of pending || []) {
      if (id === vendor && !settings.conversationsByVendor[vendor]?.includes(item)) pending.delete(item);
      else if (id === vendor && !others.has(item) && item.messages.at(-1)?.role === "assistant") others.set(item,null);
    }
    // Update only changing counters. Do not destroy a focused control each tick.
    const key = JSON.stringify([
      vendor, conv.id, active?.runToken, mark?.at,
      active?.task && [status(active, this._actionPending),!!active.questionCardEl,canPause(active),canBackground(active)],
      Array.from(others, ([item,run]) => [item.id,run?.runToken])
    ]);
    if (this._taskLayout !== key || this._taskHost !== tray) {
      this._taskLayout = key;
      this._taskHost = tray;
      this._taskRefresh = [];
      tray.empty();
      const row = () => tray.createDiv({ cls: "mais-task-row" });
      if (active?.task) this._taskRefresh.push(appendActive(this,row(),active));
      else if (mark) appendCheckpoint(this,row(),conv,mark);
      for (const [item,run] of others) this._taskRefresh.push(appendBackground(this,row(),item,run,vendor));
      tray.classList.toggle("is-hidden",!tray.childElementCount);
    }
    for (const refresh of this._taskRefresh) refresh();
  }
};

module.exports = { decisionLabel, sidebarTaskMethods };
