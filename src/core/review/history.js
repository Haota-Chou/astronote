"use strict";


function rememberEdit(plugin, change) {
  const edits = plugin.recentEdits || (plugin.recentEdits = []);
  edits.push(change);
  while (edits.length > 8 || (edits.length > 1 && edits.reduce((n, e) => n + e.before.length + e.after.length, 0) > 4000000)) edits.shift();
  plugin.updateUndo?.();
}

module.exports = { rememberEdit };
