"use strict";

const { terms, normalize } = require("./similarity.js");

// Query-local weighted term vectors. Names and headings carry more weight than
// repeated body matches. A tag/edge can explain a neighbor but never a reading.
const boosts={name:3.8,alias:3.4,tag:2.6,heading:3,claim:2.4,body:1,read:1.6};
const bland=/^(?:复习|课程|资料|笔记|课程资料|实验|作业|错题|考试|重点|课堂|chapter|lab|notes|review|class|exam|exercise)s?$/i;
const key=v=>normalize(v).trim().replace(/^#/,"");
function queryTerms(query) {
  const phrase=key(query);
  const important=[...terms(phrase)].sort((a,b)=>b.length-a.length).slice(0,80);
  return {phrase,important:important.length?important:phrase?[phrase]:[]};
}
function entry(path) {
  return {path,hits:new Map(),reasons:new Set(),labels:[],links:new Set(),exact:0,length:0};
}
function analyze(row,q,where,content,locator={}) {
  const literal=typeof content==="string"?normalize(content):"";
  const words=literal?null:content;
  if(!words && !literal)return;
  const boost=boosts[where] || 1;
  let matched=0;
  for(const word of q.important) {
    if(words?!words.has(word):!literal.includes(word))continue;
    if(!words && /^[a-z\d]+$/.test(word) && word.length<4 &&
      !new RegExp("(?:^|[^a-z0-9])"+word+"(?:$|[^a-z0-9])").test(literal))continue;
    const hit=row.hits.get(word) || {best:0,frequency:0};
    hit.best=Math.max(boost,hit.best);
    hit.frequency++;
    row.hits.set(word,hit);
    matched+=Math.min(5,word.length);
  }
  if(where==="body")row.length+=literal.length;
  if(!matched)return;
  const exact=literal && q.phrase && literal.includes(q.phrase);
  if(exact)row.exact=Math.max(row.exact,boost);
  const strength=boost * (matched+(exact?20:0));
  if((locator.line || locator.page) && strength>(row.peak || 0)) {
    row.peak=strength;
    row.location=locator;
  }
  row.reasons.add(where);
}
function contribute(row,key,magnitude) {
  row.score+=magnitude;row.reasons.add(key);
}
function scoreRows(rows,q) {
  const n=rows.length,df=new Map(),tags=new Map(),lookup=new Map();
  for(const row of rows){
    row.reasons=new Set([...row.reasons].filter(k=>Object.hasOwn(boosts,k)));
    lookup.set(row.path,row);
    for(const word of row.hits.keys())df.set(word,(df.get(word)||0)+1);
    for(const label of new Set(row.labels.map(key))) {
      if(label.length<2 || bland.test(label))continue;
      if(!tags.has(label))tags.set(label,new Set());
      tags.get(label).add(row);
    }
  }
  const weights=new Map(q.important.map(word=>[word,(1+Math.log((n+1)/(1+(df.get(word)||0))))*Math.min(4,word.length)]));
  const queryNorm=Math.sqrt([...weights.values()].reduce((sum,v)=>sum+v*v,0)) || 1;
  for(const row of rows) {
    let numerator=0,denominator=0;
    for(const [word,hit] of row.hits) {
      const idf=weights.get(word),value=idf*(hit.best+0.22*Math.log(Math.min(12,hit.frequency)));
      numerator+=value*idf;denominator+=value*value;
    }
    const cosine=numerator/(queryNorm*Math.sqrt(denominator || 1));
    row.score=cosine*(26+Math.min(25,Math.sqrt(denominator)))+row.exact*14;
    row.strong=row.exact>0 || cosine>=0.58;
    if(!row.strong && row.hits.size<=1 && q.important.length>=4)row.score=0;
  }
  // Expand one hop from direct matches only. No iterative popularity feedback.
  const linked=new Set(),neighbors=new Set();
  const anchors=new Set(rows.filter(v=>v.strong).sort((a,b)=>b.score-a.score).slice(0,24));
  for(const row of rows) {
    for(const path of row.links){
      const peer=lookup.get(path);
      if(!peer || peer===row)continue;
      if(anchors.has(peer))linked.add(row);
      if(anchors.has(row))linked.add(peer);
    }
  }
  for(const group of tags.values()){
    if(group.size<2 || group.size>Math.min(80,Math.max(10,n*.25)) || ![...group].some(v=>anchors.has(v)))continue;
    for(const row of group)if(!anchors.has(row))neighbors.add(row);
  }
  const aliases=[...new Set([...anchors].flatMap(v=>v.aliases || []).map(key))].filter(v=>
    v!==q.phrase && !bland.test(v) && v.length>=3 && v.length<=80).slice(0,64);
  const ranked=[];
  for(const row of rows) {
    if(!row.strong && aliases.length && aliases.some(term=>row.title?.includes(term))) {
      neighbors.add(row);contribute(row,"alias_neighbor",14);
    }
    if(linked.has(row))contribute(row,"link",19);
    if(neighbors.has(row) && !row.reasons.has("alias_neighbor"))contribute(row,"shared_tag",13);
    if(!row.score)continue;
    if(row.pinned)contribute(row,"pin",9);
    if(row.recent)contribute(row,"recent",5*row.recent);
    ranked.push({path:row.path,...row.location,rank:Math.round(row.score*10)/10,reasons:[...row.reasons],
      neighbor:!row.strong && (linked.has(row) || neighbors.has(row))});
  }
  return ranked.sort((a,b)=>b.rank-a.rank || a.path.localeCompare(b.path,undefined,{numeric:true}));
}

module.exports = { queryTerms, entry, analyze, scoreRows };
