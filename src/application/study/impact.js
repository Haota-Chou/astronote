"use strict";

const { permitted, listSources } = require("./catalog.js");
const { terms, topicMatch } = require("../../core/study/similarity.js");
const { clean, safeText, canKeep, canRemember } = require("../../core/study/state.js");
const { kindOf, relationship } = require("../../core/study/citations.js");

function rememberTopics(study,row,r) {
  const value=r.text || r.content;
  if(!value || typeof value!=="string" || r.redacted || !canKeep(study.scope.j.data,value))return;
  if(!study.topicIndex)study.topicIndex=new Map();
  if(!study.topicIndex.has(row.id))study.topicIndex.set(row.id,new Set());
  const words=study.topicIndex.get(row.id);
  // A turn-local sketch, not another copy of the pages in the journal.
  if(words.size<22000)for(const word of terms(value.slice(0,16000))) {
    words.add(word);if(words.size>=22000)break;
  }
}

function matchOutline(view,study,source) {
  const s=study.scope, project=s.project, data=s.j.data;
  const words=study.topicIndex?.get(source.id);
  if(!words || source.stale || !source.path || study.ignored.includes(source.path))return null;
  const items=[], seen=new Set();
  const candidates=[...Object.values(project.outputs),...listSources(view,s,study.ignored).filter(row=>row.opened)];
  for (const file of candidates) {
    if(!file.path || !/\.md$/i.test(file.path) || file.path===source.path || seen.has(file.path) ||
        study.ignored.includes(file.path) || !permitted(view,s,file.path))continue;
    seen.add(file.path);
    const item=view.app.vault.getAbstractFileByPath(file.path);
    if(!item || item.children)continue;
    const hs=view.app.metadataCache.getFileCache(item)?.headings || [];
    for (const h of hs) {
      if(!safeText(h.heading,180) || !canRemember(data,h.heading) || !topicMatch(h.heading,words))continue;
      const section=clean(h.heading,180);
      const exact=project.dependencies.find(d=>d.output===file.path && d.section===section && d.source===source.id && d.via!=="match");
      if(exact)continue;
      const link=relationship(project,source,file.path,section,kindOf(section),"match");
      if(!link || link.reviewed && link.generation===source.generation)continue;
      link.dirty="possible_match";
      items.push(link);
    }
  }
  return items;
}

function updateForFact(s,key) {
  const material=terms(key);
  for(const d of s.project.dependencies) {
    if(topicMatch(d.section,material) || topicMatch(d.output,material) ||
        d.kind==="plan" && /(?:截止|日期|考试|时间|安排|deadline|schedule|exam)/i.test(key))d.dirty="preference_changed";
  }
}

module.exports = { rememberTopics, matchOutline, updateForFact };
