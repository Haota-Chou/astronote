"use strict";

// Identifiers never outlive this turn. A page can replace its controls, change
// a fragment/query, or reopen in another tab. None renew an explicit refusal.
function pageIdentity(page) {
  try {
    const url = new URL(page?.url);
    return url.origin+url.pathname;
  } catch (_) { return ""; }
}

const activates = new Set(["click","double_click","drag","press","fill","select","submit","next","previous"]);
function pagePermissions() {
  const declined = new Set(), kept = new WeakSet();
  return {
    deny(page,kind = "activate") {
      if (kind === "close") { if (page?.guest) kept.add(page.guest); }
      else declined.add(pageIdentity(page));
    },
    blocked(page,arg) {
      if (arg?.action === "close_tab") return !!page?.guest && kept.has(page.guest);
      if (!declined.has(pageIdentity(page))) return false;
      return activates.has(arg?.action) || arg?.action === "open" && /^p/.test(arg.ref);
    }
  };
}

// File operations target their arguments or the immutable send-time path.
// Only actions that depend on a live UI or host command need foreground focus.
const surface = new Set(["run","cursor","selection","state","layout"]);
const defaultPath = new Set(["read","outline","links"]);
function needsForeground(arg) {
  return surface.has(arg?.action);
}

function requestedFile(arg,initial,vault) {
  if (arg.path || !defaultPath.has(arg.action)) return arg;
  if (!initial?.path || initial.file?.path !== initial.path ||
      vault.getAbstractFileByPath(initial.path) !== initial.file) return null;
  return {...arg,path:initial.path};
}

module.exports = { pagePermissions, needsForeground, requestedFile };
