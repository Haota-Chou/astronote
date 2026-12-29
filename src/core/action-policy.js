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

// A user focus change does not implicitly authorize the newly visible file.
// Reads that already name their own object do not depend on foreground focus.
const backgroundReads = new Set(["search","list","fulltext","read_many","attachments","history","diff","read","outline","links"]);
function needsForeground(arg) {
  return !backgroundReads.has(arg?.action) || ["read","outline","links"].includes(arg.action) && !arg.path;
}

module.exports = { pagePermissions, needsForeground };
