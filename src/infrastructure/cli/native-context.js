"use strict";

const { createHash } = require("crypto");

// Only compare auto-attached suffixes which the caller assembled. Never
// inspect or deduplicate user text, quoted material, or explicit attachments.
// Keep digests, not snapshots. A new process, omission or compaction resets
// the cache. Authorization for every tool still runs in the current turn.
function nativeContext(client,prompt,run,useTools) {
  const digest=text=>text ? createHash("sha256").update(text).digest("hex") : "";
  const note=run.autoNote || "";
  const browser=run.browser;
  const tools=useTools && browser?.auto && !browser.manual ? browser.packet || "" : "";
  const scope=digest(tools && JSON.stringify([browser.rules,browser.localOnly,browser.enhanced]));
  const same=client.reused && !client.compacted;
  const suffix=tools+note;
  const matches=!!suffix && prompt.endsWith(suffix);
  const noteHash=digest(note);
  const reusedNote=matches && same && !!note && client.noteHash===noteHash;
  const reusedGuide=matches && same && !!tools && !browser.firstRules && scope===client.guideHash;
  const text=matches ? prompt.slice(0,-suffix.length)+(reusedGuide ? "" : tools)+(reusedNote ? "" : note) : prompt;
  return {
    text, reusedNote, reusedGuide,
    delivered() {
      client.noteHash=matches && !client.compacted ? noteHash : "";
      client.guideHash=matches && !client.compacted ? scope : "";
    }
  };
}

module.exports = { nativeContext };
