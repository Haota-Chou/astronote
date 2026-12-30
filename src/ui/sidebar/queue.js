"use strict";

const { currentDraft, dirtyDraft, recoverHeld } = require("../../application/sessions/recovery.js");
const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

function recoveredTray(view,state) {
  const tray=view.recoveredTrayEl;
  if(!tray)return;
  const rows=state?.held || [];
  if(tray._same===rows && tray._count===rows.length && tray._first===rows[0])return;
  tray._same=rows;tray._count=rows.length;tray._first=rows[0];
  tray.empty();tray.classList.toggle("is-hidden",!rows.length);
  if(!rows.length)return;
  const head=tray.createDiv({cls:"mais-queue-head"});
  head.createSpan({cls:"mais-queue-title",text:tr("Unsent · {0}","未发送 · {0}",rows.length)});
  const list=tray.createDiv({cls:"mais-queue-list"});
  rows.forEach((draft,index)=>{
    const label=draft.text || draft.attachments[0]?.name || tr("Attachment","附件");
    const b=list.createEl("button",{cls:"mais-draft-edit",attr:{type:"button",title:tr("Return to editor","取回编辑")}});
    setIcon(b.createSpan(),"pencil");
    b.createSpan({text:label.slice(0,120)});
    b.addEventListener("click",event=>{
      if(event.isTrusted && currentDraft(view)===state && rows[index]===draft)recoverHeld(view,index);
    });
  });
}

const sidebarQueueMethods = {
  renderQueueTray() {
    if (!this.queueTrayEl) return;
    const conv = this.getCurrentConversation();
    const draft=currentDraft(this,conv);
    recoveredTray(this,draft);
    dirtyDraft(this,conv);
    const convId = conv ? conv.id : "";
    const items = convId ? this.getQueueForConv(convId) : [];
    const convBusy = this.isConvBusy(convId);
    const isPaused = Boolean(convId && this.queuePausedByConv && this.queuePausedByConv.get(convId) && !convBusy);

    this.queueTrayEl.empty();
    if (!items || items.length === 0) {
      this.queueTrayEl.classList.add("is-hidden");
      return;
    }
    this.queueTrayEl.classList.remove("is-hidden");

    const head = this.queueTrayEl.createDiv({ cls: "mais-queue-head" });
    const headLeft = head.createDiv({ cls: "mais-queue-head-left" });
    const headIcon = headLeft.createSpan({ cls: "mais-queue-head-icon" });
    setIcon(headIcon, "layers");
    if (!headIcon.querySelector("svg")) setIcon(headIcon, "list-checks");
    headLeft.createSpan({
      cls: isPaused ? "mais-queue-title is-paused" : "mais-queue-title",
      text: isPaused ? tr("Queue paused · {0}", "队列已暂停 · {0}", items.length) : tr("Queued · {0}", "待执行队列 · {0}", items.length)
    });

    const headActions = head.createDiv({ cls: "mais-queue-head-actions" });
    if (isPaused) {
      const resumeBtn = headActions.createEl("button", {
        cls: "mais-queue-head-btn is-resume",
        attr: { type: "button", title: tr("Resume from the first queued message", "从队列第一条继续执行") }
      });
      const rIcon = resumeBtn.createSpan({ cls: "mais-queue-btn-icon" });
      setIcon(rIcon, "play");
      resumeBtn.createSpan({ text: tr("Resume", "继续") });
      resumeBtn.addEventListener("click", () => {
        this.resumeQueueForConv(convId);
      });
    }

    const clearBtn = headActions.createEl("button", {
      cls: "mais-queue-head-btn",
      attr: { type: "button", title: tr("Clear pending messages", "清空待执行队列") }
    });
    clearBtn.setText(tr("Clear", "清空"));
    clearBtn.addEventListener("click", () => {
      this.clearQueueForConv(convId);
    });

    if (isPaused && (!draft?.db || !draft.s.j.data.recovery || draft.issue)) {
      this.queueTrayEl.createDiv({
        cls: "mais-queue-title mais-queue-memory", attr: { role: "status" },
        text: tr("Queued drafts are only in memory. Keep this sidebar open.", "排队草稿仅保存在内存中，请保持侧栏打开。")
      });
    }
    const listEl = this.queueTrayEl.createDiv({ cls: "mais-queue-list" });
    items.forEach((item, idx) => {
      const row = listEl.createDiv({ cls: "mais-queue-item" });
      row.createSpan({ cls: "mais-queue-idx", text: String(idx + 1) });
      const labelText = (item.rawPrompt || item.effectivePrompt || "").replace(/\s+/g, " ").trim() || tr("Analyze attachments", "附件分析");
      row.createSpan({
        cls: "mais-queue-text",
        text: labelText,
        attr: { title: item.rawPrompt || item.effectivePrompt || "" }
      });
      if (Array.isArray(item.attachments) && item.attachments.length > 0) {
        row.createSpan({
          cls: "mais-queue-att-badge",
          text: tr("+{0} attached", "+{0} 附件", item.attachments.length)
        });
      }

      const acts = row.createDiv({ cls: "mais-queue-item-actions" });
      const steerBtn = acts.createEl("button", {
        cls: "mais-queue-act-btn is-steer",
        attr: {
          type: "button",
          title: convBusy ? tr("Insert now. A new context can interrupt this task.", "立即插入，切换上下文可能中断本轮。") : tr("Run this first", "立即优先执行此条"),
          "aria-label": tr("Run now", "立即插入执行")
        }
      });
      setIcon(steerBtn, "zap");
      steerBtn.addEventListener("click", () => {
        this.steerQueuedItem(convId, item.id);
      });

      if (idx > 0) {
        const upBtn = acts.createEl("button", {
          cls: "mais-queue-act-btn",
          attr: { type: "button", title: tr("Move up one position", "上移一位"), "aria-label": tr("Move up", "上移") }
        });
        setIcon(upBtn, "arrow-up");
        upBtn.addEventListener("click", () => {
          this.moveQueuedItemUp(convId, item.id);
        });
      }

      const editBtn = acts.createEl("button", {
        cls: "mais-queue-act-btn",
        attr: { type: "button", title: tr("Move back to the input to edit", "撤回输入框修改"), "aria-label": tr("Edit", "编辑") }
      });
      setIcon(editBtn, "edit-3");
      editBtn.addEventListener("click", () => {
        this.editQueuedItem(convId, item.id);
      });

      const delBtn = acts.createEl("button", {
        cls: "mais-queue-act-btn is-danger",
        attr: { type: "button", title: tr("Remove from queue", "移出队列"), "aria-label": tr("Remove", "移除") }
      });
      setIcon(delBtn, "x");
      delBtn.addEventListener("click", () => {
        this.removeQueuedItem(convId, item.id);
      });
    });
  }
};

module.exports = { sidebarQueueMethods };
