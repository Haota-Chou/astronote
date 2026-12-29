"use strict";

const { onWrite } = require("../core/study/trace.js");
const path = require("path");
const { tr } = require("../i18n/index.js");
const { assetKinds, extension, plainVaultPath, safeSource } = require("../core/vault-operations.js");
const { forgetEdit, rememberEdit } = require("../core/review/history.js");
const { linkEdits, patchLinks, wikiTarget } = require("../core/review/link-repair.js");
const { approvalText, assertAllowed, assertTarget, assetLimit, batchLimit, characterLimit, effective, failure,
  highRisk, previewRows, resultError, validateRows } = require("../core/review/vault.js");
const { binary, inspect, target, vaultPath } = require("../infrastructure/storage/vault-files.js");
const { listHistory, loadHistory } = require("../infrastructure/storage/vault-journal.js");
const { commitVault, rollbackPlan } = require("../infrastructure/storage/vault-transaction.js");

const posix = path.posix;
const md = name => extension(name) === "md";
const validKind = name => assetKinds.has(extension(name));

function editText(before,change) {
  if (change.action === "append") return before + change.text;
  if (change.action === "attach") return before + (before && !before.endsWith("\n") ? "\n" : "") + "![["+wikiTarget(change.to)+"]]\n";
  const at = before.indexOf(change.before);
  if (at < 0 || at !== before.lastIndexOf(change.before))
    throw failure("conflict","The expected passage must occur exactly once. Read again.");
  return before.slice(0,at)+change.text+before.slice(at+change.before.length);
}

async function prepareChanges(env,changes) {
  const {app,allowed} = env;
  const records = new Map(), moves = new Map(), repairs = new Map(), references = new Map();
  let links = 0, scan = 0, characters = 0, bytes = 0;
  const get = async (name,keepBytes = false) => {
    if (!records.has(name)) {
      if (records.size >= batchLimit) throw failure("limit","Too many affected files. Split the operation first.");
      const item = await inspect(env,name,undefined,keepBytes);
      if (typeof item.before === "string") characters += item.before.length;
      else bytes += item.before?.size || 0;
      if (bytes > assetLimit || characters > characterLimit)
        throw failure("limit","Split this transaction into smaller groups of files.");
      records.set(name,{...item,after:item.before,edits:[]});
    }
    return records.get(name);
  };
  const reference = async name => {
    if (!references.has(name)) {
      const item = await inspect(env,name);
      assertTarget(item.file);
      references.set(name,item);
    }
  };
  for (const change of changes) {
    const name = vaultPath(env,change.path).relPath;
    let to = change.to && vaultPath(env,change.to).relPath;
    const action = change.action;
    assertAllowed(allowed);
    assertTarget(validKind(name) && (!to || validKind(to)));
    if (action === "repair_links") {
      assertTarget(extension(name) === extension(to) && !(await target(env,name)).file && !repairs.has(name));
      await reference(to);
      repairs.set(name,to);
      continue;
    }
    const row = await get(name,action === "trash");
    if (action === "create") {
      assertTarget(md(name) && !row.file && row.after === null);
      row.after = change.text;
      continue;
    }
    assertTarget(row.after !== null);
    if (action === "move" || action === "rename") {
      if (action === "rename") {
        if (!to.includes("/")) to = posix.join(posix.dirname(name),to);
        assertTarget(posix.dirname(to) === posix.dirname(name));
      }
      assertTarget(row.file && !row.to && extension(name) === extension(to) && !(await target(env,to)).file);
      row.to = to;
      moves.set(name,to);
    } else if (action === "trash") {
      assertTarget(row.file && !row.to && !row.edits.length);
      row.after = null;
    } else {
      assertTarget(md(name));
      if (action === "attach") {
        assertTarget(!md(to));
        await reference(to);
      }
      row.edits.push({...change,to});
    }
  }
  for (const name of references.keys()) {
    if (records.has(name)) assertTarget(!records.get(name).to && records.get(name).after !== null);
  }
  if (moves.size || repairs.size) {
    for (const file of app.vault.getMarkdownFiles()) {
      if (++scan % 300 === 0) await new Promise(resolve=>setTimeout(resolve,0));
      assertAllowed(allowed);
      if (!plainVaultPath(file.path,app.vault.configDir) || records.get(file.path)?.after === null) continue;
      const edits = linkEdits(app,file,moves,repairs);
      if (!edits.length) continue;
      const row = await get(file.path);
      assertTarget(row.file === file);
      row.after = patchLinks(row.before,edits);
      links += edits.length;
    }
  }
  const rows = [];
  for (const row of records.values()) {
    for (const change of row.edits) row.after = editText(row.after,change);
    if (effective(row)) rows.push(row);
  }
  if (rows.length) validateRows(rows,app.vault.configDir);
  return {rows,links,references:[...references.values()]};
}

async function history(env,a) {
  const dir = env.app.vault.configDir;
  const name = a.path && vaultPath(env,a.path).relPath;
  const matches = row => !name || row.path === name || row.to === name;
  const offset = a.offset || 0;
  if (a.action === "diff") {
    const {rows,meta} = await loadHistory(env.root,dir,a.transaction);
    assertAllowed(env.allowed);
    return {transaction:meta.id,status:meta.status,...previewRows(rows.filter(matches),offset)};
  }
  const list = (await listHistory(env.root,dir)).filter(m=>m.items.some(matches));
  assertAllowed(env.allowed);
  return {count:list.length,transactions:list.slice(offset,offset+12).map(m=>({
    transaction:m.id,time:new Date(m.time).toISOString(),status:m.status,...(m.undoOf ? {undoOf:m.undoOf} : {}),
    ...(m.source ? {source:safeSource(m.source)} : {}),count:m.items.length,items:m.items.filter(matches).slice(0,8)
  })),...(offset+12 < list.length ? {next:{offset:offset+12}} : {})};
}

function vaultEdits(view,session,runCtx,current,writable,mode) {
  const {app,plugin} = view, root = runCtx.context.workspacePath;
  let pending, serial = 0;
  const denied = () => runCtx.vaultWriteDenied || session.refused;
  const refused = () => ({code:"denied",error:"Not approved. Do not retry or use another tool."});
  function environment(permission) {
    return {app,root,allowed:()=>current() && writable() && !denied() && permission === mode()};
  }

  async function apply(env,plan,a) {
    const {rows,undoOf} = plan;
    assertAllowed(env.allowed);
    const danger = rows.some(highRisk) || rows.length > 24;
    if (rows.length && (undoOf || danger || mode() === "workspace-ask")) {
      const trash = a.action === "trash";
      const title = undoOf ? tr("Roll back these changes?","回滚这些修改？") :
        trash ? tr("Move this file to trash?","将文件移到回收站？") :
          tr("Apply these vault changes?","应用这些库内修改？");
      const detail = (trash ? tr("Moves to .trash. Links may stop working.","移到库内 .trash，相关链接可能失效。")+"\n" : "") +
        (plan.source ? plan.source+"\n" : "") + approvalText(rows);
      const ok = await session.confirm({title,target:rows.length === 1 ? rows[0].path :
        tr("{0} files in this vault","当前库的 {0} 个文件",rows.length),detail,danger,
        approve:undoOf ? tr("Roll back","回滚") : trash ? tr("Move to trash","移到回收站") : tr("Apply once","应用一次")});
      if (!ok) {
        runCtx.vaultWriteDenied = true;
        pending = null;
        return refused();
      }
    }
    assertAllowed(env.allowed);
    const result = await commitVault(env,plan);
    if (result.error) return result;
    const report = result.transaction ? await onWrite(runCtx,rows) : {};
    if (undoOf) {
      const edit = plugin.recentEdits?.find(item=>item.transaction === undoOf);
      if (edit) forgetEdit(plugin,edit);
    } else if (result.transaction) {
      // Keep only live identities in the sidebar stack. The complete inverse
      // belongs to the journal, including binary data and link repairs.
      const files = new Map();
      for (const row of rows) {
        const name = row.to || row.path;
        if (row.after !== null) files.set(name,app.vault.getAbstractFileByPath(name));
      }
      const target = rows.length === 1 ? rows[0].to || rows[0].path :
        tr("{0} files in this vault","当前库的 {0} 个文件",rows.length);
      rememberEdit(plugin,{root,target,transaction:result.transaction,files,before:"",after:""});
    }
    const status = {trash:"trashed",move:"moved",rename:"renamed",attach:"updated",repair_links:"repaired"}[a.action];
    return {...result,...report,...(plan.links !== undefined ? {links:plan.links} : {}),
      ...(status && rows.length ? {status,path:rows[0].path,...(rows[0].to ? {to:rows[0].to} : {})} : {})};
  }

  // Only local computations may supply a full, already inspected editor snapshot.
  // Reuse the normal journal, approval path and optimistic concurrency checks.
  function notePreview(snapshot,after,allowed) {
    const permission=mode(),env=environment(permission);
    assertAllowed(env.allowed);
    assertAllowed(allowed);
    assertTarget(snapshot.file && md(snapshot.path) && typeof snapshot.before==="string" && typeof after==="string");
    const row={...snapshot,after};
    validateRows([row],app.vault.configDir);
    const ref="p"+(++serial);
    pending={ref,permission,plan:{rows:[row],links:0,references:[],allowed}};
    return {status:"preview",ref};
  }

  async function call(a) {
    if (a.action === "history" || a.action === "diff") return history({app,root,allowed:current},a);
    if (denied()) return refused();
    const permission = mode(), env = environment(permission);
    assertAllowed(env.allowed);
    const last = pending;
    pending = null;
    let plan;
    if (a.action === "rollback") plan = await rollbackPlan(env,a.transaction);
    else if (a.ref) {
      if (!last || last.ref !== a.ref || last.permission !== permission)
        throw failure("stale","This preview is no longer valid. Review the current files.");
      plan = last.plan;
      if (plan.allowed) {
        const previous = env.allowed;
        env.allowed = () => previous() && plan.allowed();
        assertAllowed(env.allowed);
      }
    } else plan = await prepareChanges(env,a.changes || [a]);
    if (a.action === "preview") {
      assertAllowed(env.allowed);
      const ref = a.ref || "p"+(++serial);
      pending = {ref,permission,plan};
      const preview = previewRows(plan.rows,a.offset || 0);
      if (preview.next) preview.next.ref = ref;
      return {status:"preview",ref,links:plan.links,...preview};
    }
    return apply(env,plan,a);
  }

  async function saveAsset(input) {
    try {
      if (denied()) return refused();
      const env = environment(mode());
      assertAllowed(env.allowed);
      const name = vaultPath(env,input?.path).relPath;
      const kind = typeof input.kind === "string" && input.kind.toLowerCase().replace(/^\./,"");
      if (!validKind(name) || kind !== extension(name) || !ArrayBuffer.isView(input.bytes) ||
          input.bytes.BYTES_PER_ELEMENT !== 1 || !input.bytes.byteLength || input.bytes.byteLength > assetLimit ||
          typeof input.source !== "string") return {code:"invalid",error:"Check the file type, byte size and destination."};
      const bytes = Buffer.from(input.bytes);
      const source = safeSource(input.source);
      let after = binary(bytes);
      if (kind === "md") after = bytes.toString("utf8");
      const row = {path:name,before:null,after,bytes};
      validateRows([row],app.vault.configDir);
      const conflict = async () => {
        const base = name.slice(0,-kind.length-1);
        for (let n=2;n<=100;n++) {
          const candidate = base+" ("+n+")."+kind;
          if (!(await target(env,candidate)).file) return {code:"conflict",error:"File exists. Use a different path.",suggestedPath:candidate};
        }
        return {code:"conflict",error:"File exists. Use a different path."};
      };
      if ((await target(env,name)).file) return conflict();
      const result = await apply(env,{rows:[row],source},{action:"asset"});
      if (result.error) return result;
      return {...result,status:"created",path:name,kind,bytes:bytes.length};
    } catch (e) { return resultError(e); }
  }
  return {call,saveAsset,notePreview};
}

module.exports = { prepareChanges, vaultEdits };
