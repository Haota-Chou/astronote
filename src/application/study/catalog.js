"use strict";

const { studyEnabled } = require("./mode.js");
const { canRefer, protectPath, protectedPath, canRemember, keyFor, underneath, workspaceKey } = require("../../core/study/state.js");
const { changeTaskPath } = require("../../core/study/tasks.js");
const { extension } = require("../../core/vault-operations.js");
const { sourceFor, markChanged, totals } = require("../../core/study/coverage.js");
const { impacts, coverageGaps } = require("../../core/study/citations.js");

const stampOf = f=>f && !f.children && Number.isFinite(f.stat?.mtime) ? [f.stat.mtime,f.stat.size].join("/") : "";
const eligible = path=>/\.(?:md|txt|pdf|docx?|xlsx?|pptx?|csv|tsv|od[pts]|mp[34]|webm|m4a|wav|png|jpe?g|gif|webp)$/i.test(path);
function permitted(view,s,path,rescan=false) {
  return !!s?.j.data.enabled && !s.chat.muted && view.plugin.settings.permissionMode!=="chat-only" &&
    workspaceKey(view.getVaultBasePath())===s.wsId && canRefer(s.j.data,s.project,path,view.app.vault.configDir,rescan);
}

function fileSource(view,s,path,missing=false) {
  if (!permitted(view,s,path))return;
  const file=view.app.vault.getAbstractFileByPath(path);
  if(file?.children || (!file || file.path!==path) && !missing)return;
  return sourceFor(s.project,{type:"vault",path,kind:extension(path),stamp:stampOf(file)});
}

function selectedFolder(view,s,folder) {
  if(!folder || !permitted(view,s,folder))return false;
  return !!view.app.vault.getAbstractFileByPath(folder)?.children;
}

// Form a denominator only for an explicit, existing subtree. Inventory means
// file metadata. Never open documents, follow symlinks or upload an index here.
function inventory(view,s,folder) {
  if (!selectedFolder(view,s,folder))return null;
  const files=view.app.vault.getFiles(),rows=[];
  let skipped=0;
  for (const file of files) {
    if(!underneath(file.path,folder))continue;
    if(!eligible(file.path) || !permitted(view,s,file.path)) {skipped++;continue;}
    const row=fileSource(view,s,file.path);
    if(row)rows.push(row);
  }
  return {rows,skipped};
}

function listSources(view,s,omissions=[]) {
  const data=s.j.data;
  return Object.values(s.project.sources).filter(row=>{
    if(!row || omissions.includes(row.id))return false;
    if(row.path)return !omissions.includes(row.path) && permitted(view,s,row.path);
    if(!canRemember(data,row.name))return false;
    if(row.url && (omissions.includes("web") || !canRemember(data,row.url)))return false;
    return true;
  });
}

function catalog(view,s,folder="",omit=[]) {
  const inv=folder && inventory(view,s,folder);
  if(folder && !inv)return null;
  const visible=listSources(view,s,omit),allowed=new Set(visible),all=inv ? inv.rows.filter(r=>allowed.has(r)):visible;
  const known=new Map(visible.map(r=>[r.id,r]));
  for(const row of visible)if(row.path) {
    const stamp=stampOf(view.app.vault.getAbstractFileByPath(row.path)) || "missing";
    if (row.stamp && row.stamp!==stamp)markChanged(row,stamp);
  }
  const rows=all.slice().sort((a,b)=>String(a.name).localeCompare(b.name,undefined,{numeric:true}));
  const files=totals(rows,!!inv);
  const deps=s.project.dependencies.filter(d=>known.has(d.source) && !omit.includes(d.output) && permitted(view,s,d.output));
  const checklist=s.project.checklist.filter(v=>canRemember(s.j.data,v.claim) && (!v.source || known.has(v.source)));
  const selected={dependencies:deps,checklist};
  const downstream=impacts(selected,visible);
  const topics=coverageGaps(selected,rows);
  return {rows,files,folder,skipped:(inv?.skipped || 0)+(inv ? inv.rows.length-all.length:0),all:visible,known,downstream,topics,deps};
}

function followPath(c,from,to) {
  let changed=false;
  if(c.muted)to="";
  if(c.recent.some(r=>r.path===from)) {
    c.recent=c.recent.filter(r=>r.path!==(to || from));
    if(to)for(const item of c.recent)if(item.path===from)item.path=to;
    changed=true;
  }
  if(c.inventory===from){c.inventory=to;changed=true;}
  for(const task of c.tasks)if(!task.closed && changeTaskPath(task,from,to))changed=true;
  return changed;
}

function refreshFiles(plugin) {
  const vault=plugin.app.vault, root=vault.adapter?.getBasePath?.();
  if(!root || !vault.on || !plugin.registerEvent)return;
  function changed(file,oldPath="",removed=false) {
    const j=plugin.journal;
    const w=j?.data.workspaces[workspaceKey(root)];
    if(!j || !file?.path)return;
    if(oldPath && protectedPath(j.data,oldPath))protectPath(j.data,file.path);
    if(!studyEnabled(plugin) || !j.data.enabled || !w)return;
    let dirty=false;
    for (const [id,p] of Object.entries(w.projects)) {
      const name=oldPath || file.path;
      if(!canRefer(j.data,p,name,vault.configDir))continue;
      const key=keyFor("vault",name), row=p.sources[key];
      const next=keyFor("vault",file.path), oldOutput=keyFor("output",name);
      const moved=oldPath && canRefer(j.data,p,file.path,vault.configDir) && !p.sources[next] && !p.outputs[keyFor("output",file.path)];
      if(oldPath || removed)for(const c of Object.values(w.chats))if(c.project===id &&
          followPath(c,name,moved?file.path:""))dirty=true;
      if (!row && !p.outputs[oldOutput] && !p.pins.includes(name))continue;
      const stamp=stampOf(vault.getAbstractFileByPath(file.path)) || "missing";
      if (moved) {
        if(row) {
          delete p.sources[key];p.sources[next]=row;
          Object.assign(row,{key:next,path:file.path,name:file.path,stamp});
        }
        if(p.outputs[oldOutput]) {
          const o=p.outputs[oldOutput];delete p.outputs[oldOutput];
          o.path=file.path;p.outputs[keyFor("output",file.path)]=o;
        }
        p.pins=p.pins.map(x=>x===name?file.path:x);
        for (const link of p.dependencies)if(link.output===name)link.output=file.path;
      } else if (row && (oldPath || row.stamp!==stamp))markChanged(row,oldPath?"missing":stamp);
      const out=p.outputs[oldOutput];
      if(out && out.stamp!==stamp)out.changed=Date.now();
      dirty=true;
    }
    if(dirty)j.save();
  }
  for (const event of ["modify","delete"])plugin.registerEvent(vault.on(event,file=>changed(file,"",event==="delete")));
  plugin.registerEvent(vault.on("rename",(file,oldPath)=>changed(file,oldPath)));
}

module.exports = { stampOf, permitted, fileSource, selectedFolder, inventory, listSources, catalog, refreshFiles };
