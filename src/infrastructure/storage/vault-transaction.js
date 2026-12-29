"use strict";

const { applyRow, checkRow, clearAddedFolders, inspect, target } = require("./vault-files.js");
const { listHistory, loadHistory, pruneHistory, restored, startHistory } = require("./vault-journal.js");
const { assertAllowed, assertTarget, failure, isBinary, resultError, reverse, same, summary, validateRows } = require("../../core/review/vault.js");

const busy = new WeakSet();

// A journal is evidence of a planned change, never permission to write.
// Accept only exact after-images. During recovery, untouched rows are skipped.
async function inverse(env,row,recovery,progress) {
  const undo = reverse(row);
  if (row.to) {
    const source = await target(env,row.path);
    if (source.file) {
      assertTarget(recovery && !(await target(env,row.to)).file);
      const prior = await inspect(env,row.path,isBinary(row.before));
      assertTarget(same(prior.before,row.before));
      return null;
    }
  }
  const now = await inspect(env,undo.path,isBinary(row.after),undo.after === null);
  if (recovery && !row.to && same(now.before,row.before)) return null;
  if (progress && now.file) assertTarget(now.file === progress.file);
  if (row.to && recovery && same(now.before,row.before)) undo.before = row.before;
  assertTarget(same(now.before,undo.before));
  return {...now,...undo,...(row.bytes ? {bytes:row.bytes} : {})};
}

async function rollbackSource(env,id,blobs) {
  assertAllowed(env.allowed);
  const dir = env.app.vault.configDir;
  const {meta,rows} = await loadHistory(env.root,dir,id,blobs);
  const recovery = ["pending","incomplete"].includes(meta.status);
  assertTarget(recovery || meta.status === "committed");
  assertTarget(!(await listHistory(env.root,dir)).some(m=>m.undoOf === id && ["committed","rolled_back"].includes(m.status)));
  assertAllowed(env.allowed);
  return {rows,meta,recovery};
}

async function rollbackPlan(env,id) {
  const {rows,meta,recovery} = await rollbackSource(env,id,true);
  const changes = [];
  for (const row of rows.reverse()) {
    const undo = await inverse(env,row,recovery);
    if (undo) changes.push(undo);
  }
  assertAllowed(env.allowed);
  return {rows:changes,undoOf:id,recovery,originHash:meta.hash,originStatus:meta.status};
}

async function compensate(env,attempts) {
  let complete = true;
  for (const {row,progress} of attempts.reverse()) {
    if (!(progress.created || progress.trashing || progress.moving || progress.editing)) continue;
    try {
      const undo = await inverse(env,row,true,progress);
      if (undo) await applyRow(env,undo,{});
    } catch (_) { complete = false; }
  }
  await clearAddedFolders(env);
  return complete;
}

async function commitVault(env,plan) {
  const {app,root,allowed} = env, {vault} = app;
  const {rows,source,undoOf} = plan;
  const dir = vault.configDir;
  if (busy.has(vault)) return {error:"A vault transaction is in progress.",code:"busy"};
  busy.add(vault);
  const attempts = [], folders = [];
  let journal;
  try {
    assertAllowed(allowed);
    if (undoOf) {
      // A pending modal grants no lock on disk. The original record must
      // still be eligible and unchanged when the user confirms.
      const {meta} = await rollbackSource(env,undoOf,false);
      assertTarget(meta.hash === plan.originHash && meta.status === plan.originStatus);
    }
    if (!rows.length) {
      if (plan.recovery && undoOf) await restored(root,dir,undoOf);
      return {status:"unchanged",items:[]};
    }
    validateRows(rows,dir);
    for (const row of rows) await checkRow(env,row);
    for (const row of plan.references || []) await checkRow(env,row);
    assertAllowed(allowed);
    try { journal = await startHistory(root,dir,rows,{source,undoOf}); }
    catch (_) { throw failure("snapshot","Unable to verify the local snapshot. No files were changed."); }
    for (const row of rows) {
      const progress = {};
      attempts.push({row,progress});
      await applyRow({...env,folders},row,progress);
    }
    // Catch drift in the first file while later files were being saved.
    for (const {row,progress} of attempts) {
      const now = await inspect(env,row.to || row.path,isBinary(row.after));
      assertTarget(same(now.before,row.after) && (!now.file || now.file === progress.file));
      if (row.to) assertTarget(!(await target(env,row.path)).file);
    }
    assertAllowed(allowed);
    await journal.finish("committed");
    const result = {status:undoOf ? "rolled_back" : "committed",transaction:journal.id,items:rows.map(summary)};
    if (journal.source) result.source = journal.source;
    if (undoOf) result.undoOf = undoOf;
    try {
      if (undoOf) await restored(root,dir,undoOf);
      await pruneHistory(root,dir,journal.id);
    } catch (_) { result.warning = "Files committed. Local history maintenance is pending."; }
    return result;
  } catch (e) {
    const error = resultError(e);
    if (!journal) return error;
    // Cancellation blocks any new work. Reverse only writes made by this call,
    // and only while the original vault and the exact after-images still match.
    const complete = await compensate({...env,folders,allowed:()=>app.vault === vault},attempts);
    let status = complete ? "aborted" : "incomplete";
    try { await journal.finish(status); }
    catch (_) { status = "pending"; }
    return {...error,transaction:journal.id,status,restored:complete,
      ...(!complete ? {error:"Some changes could not be restored safely. Check history and resolve conflicts before rollback."} : {})};
  } finally { busy.delete(vault); }
}

module.exports = { commitVault, rollbackPlan };
