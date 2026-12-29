"use strict";

// An opt-in is not inherited from an older journal, workspace, message or model.
function studyEnabled(plugin) {
  return plugin?.settings?.studyMode === true && !plugin._changingStudyMode;
}

module.exports = { studyEnabled };
