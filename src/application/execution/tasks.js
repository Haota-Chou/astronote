"use strict";

const { createHash } = require("crypto");
const { Notice } = require("obsidian");
const { restrictPermission, usesCli } = require("../../core/permissions.js");
const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { tr } = require("../../i18n/index.js");
const { releaseRun } = require("./lifecycle.js");

// A checkpoint belongs to the last confirmed question, not a replayable
// payload. No credentials, CLI arguments, tool results, approvals or page
// handles are written here. The digest detects changes to the destination
// and question. It is not a source of authority.
const owners = new WeakMap();
const nativeClosing = new WeakSet();
const checkpointInterval = 30000;
const operations = new Set(["read_file", "write_file", "list_files", "search_files", "read_attachment",
  "obsidian_browser", "obsidian_vault", "obsidian_computer", "file", "command", "read", "search"]);

// Keep only an enumerated operation and numeric cursor. A returned label,
// URL, tool input, document payload or the model's reasoning must not become
// part of a continuation prompt.
function cursor(name, result) {
  if (!operations.has(name) || result?.error) return "";
  const parts = [name];
  for (const key of ["page", "nextOffset"]) {
    const n = result?.[key];
    if (Number.isSafeInteger(n) && n > 0) parts.push(key + "=" + n);
  }
  return parts.join(" ");
}

function binding(vendor, conv, context, message, access) {
  const { cfg, profile, workspacePath } = context;
  const target = usesCli(vendor, cfg) ? ["cli", cfg.cliPath] : ["api", cfg.baseUrl];
  return createHash("sha256").update(JSON.stringify([
    vendor, conv.id, conv.sessionId || "", target, workspacePath, access,
    profile.effectiveModelId || profile.modelId, cfg.model, profile.fastMode, message.content
  ])).digest("hex");
}

function checkpointFor(conv) {
  const msg = conv?.messages?.at(-1);
  const mark = msg?._taskCheckpoint;
  if (!mark || mark.version !== 1 || msg.role !== "user" || msg._pendingDispatch ||
      owners.has(conv) || nativeClosing.has(conv) || !/^[a-f0-9]{64}$/.test(mark.binding) ||
      !Number.isSafeInteger(mark.steps) || mark.steps < 0 || !Number.isSafeInteger(mark.at) ||
      mark.last && (typeof mark.last !== "string" || !operations.has(mark.last.split(" ")[0]) ||
        !/^\w+(?: page=[1-9]\d{0,15})?(?: nextOffset=[1-9]\d{0,15})?$/.test(mark.last)) ||
      !["read-only","chat-only"].includes(mark.access)) return null;
  return mark;
}

function pendingChoice(run) {
  return !!(run.pendingQuestionReject || run.approvalModal || run.questionCardEl || run.browser?.confirming);
}

function canPause(run) {
  return !!run?.task && !run.task.finished && !run.question._pendingDispatch && !pendingChoice(run) &&
    run.conv.messages.at(-1) === run.question && (!run.task.cli || !run.contextFree && !!(run.child && run.conv.sessionId));
}

function canBackground(run) {
  // Switching chats revokes a bound tab or an Obsidian window grant.
  // Do not offer to move that capability to another conversation.
  const browser = run?.browser;
  return !!run?.task && !run.task.finished && !run.question._pendingDispatch && !pendingChoice(run) &&
    (!browser || browser.auto && !browser.engaged && !browser.packet && !browser.transport);
}

function validOwner(view, run) {
  return !view._closed && !!run && view.getRunForConv(run.convId) === run &&
    view.isViewingConv(run.convId, run.vendorId) && view.getCurrentConversation() === run.conv;
}

function currentContext(view, vendor) {
  // An explicit continuation must never attach a newly focused note or tab.
  return view.captureTurnContext(vendor, [], { continuation: true });
}

function unavailable() {
  new Notice(tr("Check the original provider, model, workspace and permissions before resuming.", "继续前请核对原服务、模型、工作空间和权限。"));
  return false;
}

function verifyContinuation(view, run, previous, mark) {
  // Saving the staged request or waiting for an approval can outlive a
  // conversation switch or a settings edit. Revalidate before dispatch.
  const current = currentContext(view, run.vendorId);
  const mode = restrictPermission(run.context.restoreAccess, current.permissionMode);
  if (!validOwner(view,run) || previous?._taskCheckpoint !== mark ||
      run.conv.messages.at(-2) !== previous || run.conv.messages.at(-1) !== run.question ||
      binding(run.vendorId, run.conv, current, previous, mark.access) !== mark.binding ||
      run.task.cli && (mode === "chat-only" || view.externalLiveState?.active)) {
    throw new Error(tr("Check the original provider, model, workspace and permissions before resuming.", "继续前请核对原服务、模型、工作空间和权限。"));
  }
  run.context.permissionMode = restrictPermission(mode, run.context.permissionMode);
}

function taskSteps(run) {
  return run.liveController?.progress?.()?.completed || 0;
}

function checkpoint(run) {
  if (!canPause(run) || owners.get(run.conv) !== run) return false;
  const access = restrictPermission("read-only", run.context.permissionMode);
  const last = run.task.last || cursor(run.liveController?.progress?.()?.last);
  const mark = {
    version: 1, at: Date.now(), steps: taskSteps(run),
    access, ...(last ? { last } : {}),
    binding: binding(run.vendorId, run.conv, run.context, run.question, access)
  };
  run.question._taskCheckpoint = mark;
  run.task.nextSave = mark.at + checkpointInterval;
  return true;
}

function saveProgress(view, run) {
  const done = saveViewState(view.plugin).then(saved => {
    if (!saved) {
      run.task.saveFailed = true;
      if (view.getRunForConv(run.convId) === run && view.getQueueForConv(run.convId).length) {
        view.queuePausedByConv.set(run.convId, true);
      }
    }
    return saved;
  });
  run.task.saving = done;
  return done;
}

function trackTask(view, run, startedAt) {
  owners.set(run.conv, run);
  const task = run.task = {
    cli: usesCli(run.vendorId,run.context.cfg), startedAt, nextSave: startedAt + checkpointInterval,
    recordTool(name, result) {
      task.last = cursor(name, result) || task.last;
    },
    async wait() {
      while (task.gate) {
        task.paused = true;
        task.pausedAt = Date.now();
        run.liveController?.setPaused?.(true);
        // A tool may have finished while the pause was pending.
        const previous = run.question._taskCheckpoint;
        if (previous && (previous.steps !== taskSteps(run) || previous.last !== task.last) && checkpoint(run)) {
          void saveProgress(view,run);
        }
        view.syncHeaderSyncIndicators();
        await task.gate.ready;
      }
    },
    tick(now) {
      if (now >= task.nextSave && !task.gate && !task.saveFailed) {
        task.nextSave = now + checkpointInterval;
        const previous = run.question._taskCheckpoint;
        if ((!previous || previous.steps !== taskSteps(run) || previous.last !== task.last) && checkpoint(run)) {
          void saveProgress(view, run);
        }
      }
      if (!task.nextUi || now >= task.nextUi) {
        task.nextUi = now + 1000;
        view.refreshTaskTray?.();
      }
    },
    release(reason) {
      // Closing the view can retain progress. Explicit Stop always removes it.
      const closing = reason === "cancel" && view._closed && checkpoint(run);
      if (owners.get(run.conv) === run) owners.delete(run.conv);
      task.finished = true;
      const gate = task.gate;
      task.gate = null;
      gate?.wake();
      if (closing) void saveProgress(view,run);
      else if (reason !== "checkpoint" && run.question._taskCheckpoint) {
        delete run.question._taskCheckpoint;
        if (reason === "cancel") void saveViewState(view.plugin);
      }
    }
  };
  return task;
}

async function pauseTask(view, run) {
  if (!validOwner(view, run) || run.task?.gate || !checkpoint(run)) return false;
  if (!run.task.cli) {
    // requestUrl cannot suspend a request in flight. Keep it in this run
    // and hold its result before any new tool or request is dispatched.
    const gate = {};
    gate.ready = new Promise(resolve => { gate.wake = resolve; });
    run.task.gate = gate;
    view.syncHeaderSyncIndicators();
    await saveProgress(view,run);
    return true;
  }
  // Native CLIs can act outside our tool loop. Stop this process instead of
  // pretending it is frozen. Do not offer a new run until it has exited.
  const child = run.child;
  if (child.exitCode == null && child.signalCode == null && typeof child.once === "function") {
    nativeClosing.add(run.conv);
    child.once("close", () => {
      nativeClosing.delete(run.conv);
      if (!view._closed) view.refreshTaskTray?.();
    });
  }
  if (!releaseRun(view, run.convId, run, "checkpoint")) return false;
  if (view.getQueueForConv(run.convId).length) view.queuePausedByConv.set(run.convId, true);
  view.syncBusyUiForCurrentConv();
  await saveProgress(view,run);
  if (!view._closed && view.isViewingConv(run.convId, run.vendorId)) {
    await view.renderMessages({ preserveScroll: true });
    view.startLiveSessionSync();
  }
  return true;
}

function resumeTask(view, run) {
  if (!validOwner(view,run) || !run.task?.gate || !canPause(run)) return false;
  const current = currentContext(view, run.vendorId);
  const mark = run.question._taskCheckpoint;
  if (!mark || binding(run.vendorId, run.conv, current, run.question, mark.access) !== mark.binding ||
      restrictPermission(run.context.permissionMode, current.permissionMode) !== run.context.permissionMode ||
      run.task.includedNote && !view.plugin.settings.includeActiveNote ||
      run.browser && (!run.browser.auto || run.browser.engaged) && !run.browser.current()) return unavailable();
  const gate = run.task.gate;
  run.task.gate = null;
  if (run.task.pausedAt) {
    run.task.startedAt += Date.now() - run.task.pausedAt;
    run.task.pausedAt = 0;
    run.liveController?.setPaused?.(false);
  }
  run.task.paused = false;
  gate.wake();
  view.syncHeaderSyncIndicators();
  return true;
}

async function backgroundTask(view, run) {
  if (!validOwner(view,run) || !canBackground(run)) return false;
  const pending = view._backgroundTasks ||= new Map();
  pending.set(run.conv, run.vendorId);
  if (pending.size > 8) pending.delete(pending.keys().next().value);
  await view.createNewConversation();
  return true;
}

async function continueCheckpoint(view, conv, mark) {
  if (view._closed || !mark || view.getCurrentConversation() !== conv ||
      checkpointFor(conv) !== mark || view.isConvBusy(conv.id)) return false;
  const vendorId = view.plugin.settings.activeVendor;
  const context = currentContext(view, vendorId);
  const question = conv.messages.at(-1);
  const access = restrictPermission(mark.access, context.permissionMode);
  if (binding(vendorId, conv, context, question, mark.access) !== mark.binding ||
      usesCli(vendorId, context.cfg) && (!conv.sessionId || access === "chat-only" || view.externalLiveState?.active)) {
    return unavailable();
  }
  // New request, same conversation. Never replay the old tool call, restore
  // grants, or send the previous attachments, queue and current draft.
  const prompt = tr("Resume read-only from the last question. {0} steps recorded. Verify prior results and continue analysis. Never repeat writes, commands or submissions. Report missing context.", "从上个问题的检查点只读续作，已记录 {0} 步。先核实已有结果，再继续分析。不要重做写入、命令或提交。缺少材料时请说明。", mark.steps) +
    (mark.last ? "\n" + tr("Checkpoint", "检查点") + " · " + mark.last : "");
  if (view.getQueueForConv(conv.id).length) view.queuePausedByConv.set(conv.id,true);
  await view.executeTurnPayload({
    convId: conv.id, vendorId, rawPrompt: prompt, effectivePrompt: prompt,
    context: Object.freeze({ ...context, restoreAccess: access, permissionMode:
      usesCli(vendorId, context.cfg) && context.permissionMode === "workspace-ask" ? "workspace-ask" : access }),
    checkpoint: mark, attachments: []
  });
  return true;
}

async function dismissCheckpoint(view, conv, mark) {
  if (view._closed || !mark || view.getCurrentConversation() !== conv ||
      checkpointFor(conv) !== mark || view.isConvBusy(conv.id)) return false;
  delete conv.messages.at(-1)._taskCheckpoint;
  view.refreshTaskTray?.();
  return saveViewState(view.plugin);
}

module.exports = {
  backgroundTask, canBackground, canPause, checkpointFor, continueCheckpoint, dismissCheckpoint,
  pauseTask, pendingChoice, resumeTask, taskSteps, trackTask, verifyContinuation
};
