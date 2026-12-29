"use strict";

const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { VIEW_TYPE_MULTI_AI } = require("../../constants.js");
const { tr } = require("../../i18n/index.js");

function studyName() {
  return tr("Course and source tracking","课程与资料追踪");
}
function studyDescription() {
  return tr("Adds study schedules, reading progress and project context. Turning this off stops participating tasks and keeps saved records.",
    "开启后可排复习日程、记录阅读进度，并向模型提供项目上下文。关闭会停止使用此功能的任务，保留已存记录。");
}

async function changeStudyMode(plugin,enabled,sync) {
  if (plugin._changingStudyMode) return false;
  const {settings} = plugin;
  if (settings.studyMode === enabled) return true;
  const views = () => plugin.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI).map(leaf=>leaf.view);
  // Invalidate queued captures as well. Enabling midway must never opt in an older draft.
  plugin._changingStudyMode = true;
  plugin._studyGeneration = (plugin._studyGeneration || 0) + 1;
  try {
    sync?.(true);
    if (!enabled) {
      for (const view of views()) {
        for (const [id,run] of view.activeRunsByConv || []) {
          if (run.collectEvidence) void view.abortConvRun(id).catch(()=>{});
        }
      }
    }
    settings.studyMode = enabled === true;
    if (await saveViewState(plugin)) return true;
    // A readback failure can follow a successful write. Persist the safe state.
    settings.studyMode = false;
    await saveViewState(plugin);
    return false;
  } finally {
    plugin._changingStudyMode = false;
    plugin.journal?.activateSharing?.(settings.studyMode);
    sync?.(false);
    for (const view of views()) {
      view.rootEl?.classList.toggle("mais-tracking",settings.studyMode);
      view.renderContextRow?.();
    }
  }
}

module.exports = { studyName, studyDescription, changeStudyMode };
