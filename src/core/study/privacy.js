"use strict";

const { canKeep, canRefer, normalized } = require("./state.js");

// Apply a new opt-out retroactively to derived local metadata. The original
// chat, user-authored notes and other vaults' shared preferences are untouched.
function purgeExcluded(state) {
  const keep=t=>typeof t==="string" && canKeep(state,t) &&
    !state.excluded.some(path=>normalized(t).replaceAll("\\","/").includes(normalized(path).replaceAll("\\","/")));
  const scrub=rows=>(rows || []).filter(r=>keep(r.key+" "+r.text));
  state.vault=scrub(state.vault);
  for(const w of Object.values(state.workspaces)) {
    for(const p of Object.values(w.projects)) {
      const eligible=path=>canRefer(state,p,path);
      p.memory=scrub(p.memory);
      p.pins=p.pins.filter(eligible);
      const blocked=new Set();
      for(const [key,row] of Object.entries(p.sources)) {
        if(row.path && !eligible(row.path) || !keep(row.name) || row.url && !keep(row.url)) {
          blocked.add(row.id);delete p.sources[key];
        } else if(row.sections)row.sections=row.sections.filter(keep);
      }
      p.dependencies=p.dependencies.filter(d=>!blocked.has(d.source) && eligible(d.output) && keep(d.section) && keep(d.locator));
      p.checklist=p.checklist.filter(e=>!blocked.has(e.source) && keep(e.claim) && (!e.heading || keep(e.heading)));
      for(const [key,row] of Object.entries(p.outputs)) {
        if(!eligible(row.path))delete p.outputs[key];
        else if(row.quality && !keep(JSON.stringify(row.quality)))delete row.quality;
      }
    }
    for(const c of Object.values(w.chats)) {
      const project=w.projects[c.project];
      const eligible=path=>canRefer(state,project,path);
      c.memory=scrub(c.memory);
      c.recent=c.recent.filter(row=>eligible(row.path));
      if (c.inventory && !eligible(c.inventory))delete c.inventory;
      for(const k of ["diagnostic","lastFault"])if(c[k] && !keep(JSON.stringify(c[k])))delete c[k];
      if (c.last && !keep(JSON.stringify(c.last)))delete c.last;
      for(const t of c.tasks) {
        t.memory=scrub(t.memory);
        for(const key of ["goal","deadline","awaiting","branchText"])if(t[key] && !keep(t[key]))t[key]="";
        if(t.dates)t.dates=t.dates.filter(d=>keep(d.value));
        for(const key of ["aliases","constraints","decisions","corrections","pending","notes","discussions","attachments"])
          if(t[key])t[key]=t[key].filter(keep);
        for(const key of ["files","outputs"])if(t[key])t[key]=t[key].filter(eligible);
        for(const r of [t.last,t.failure,...(t.events || [])])if(r?.path && !eligible(r.path))delete r.path;
      }
    }
  }
}

module.exports = { purgeExcluded };
