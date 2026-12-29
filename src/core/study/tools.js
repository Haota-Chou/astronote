"use strict";

const { safeText } = require("./state.js");
const { origins, studyParts, scopeFlags } = require("./citations.js");

const { validSchedule } = require("./schedule.js");

const studyActions=["coverage","impact","cite","schedule","quality","related"];
const span={type:"string",maxLength:240};
const minutes={type:"integer",minimum:1,maximum:1440};
const names=list=>({type:"string",enum:list});
const studyFields={
  hours:span,silent:span,from:span,through:span,dailyLimit:minutes,focus:minutes,rest:{type:"integer",minimum:0,maximum:180},
  sourceId:{type:"string",maxLength:96},claim:{type:"string",maxLength:220},
  origin:names(origins),scope:names(scopeFlags),part:names(studyParts),
  time:{type:"number",minimum:0},output:{type:"string",maxLength:1024},section:{type:"string",maxLength:180}
};
const studyHelp="coverage(path? folder,offset?) counts delivered source text and gaps, impact(path? newly read source,offset?) lists stale output sections and possible heading matches. " +
  "cite(path or sourceId,claim,origin,page? or heading? or time?,scope?,part?,output?,section?) records an unverified attribution to evidence returned in this turn. " +
  "related(query,path? folder) ranks local concepts, links and previous materials. Choose a folder to include unvisited note text. Use next for more. " +
  "quality(path,offset?) checks Markdown, links, formulas, schedules and any authorized reading viewport. Writing does not mean reviewed. " +
  "schedule(path,from,through?,hours?,silent?,rest?,dailyLimit?,focus?,offset?) previews remaining rows in Markdown study schedules. Use local YYYY-MM-DD HH:mm for from and through, comma-separated HH:mm-HH:mm windows for hours and silent, minutes for limits. " +
  "Use excluded only for explicit exclusions. A title, excerpt, frame, search or plan never proves completion. ";
function validStudyAction(arg) {
  const only=(...keys)=>Object.keys(arg).every(k=>k==="action" || keys.includes(k));
  if(arg.action==="related")return only("query","path","offset","within","revision") && safeText(arg.query,160) &&
    (!("within" in arg) || Number.isSafeInteger(arg.within) && arg.within>=0) &&
    ((!arg.offset && !arg.within && !("revision" in arg)) ||
      Number.isSafeInteger(arg.offset) && arg.offset>0 && typeof arg.revision==="string" && /^a[a-f0-9]{24}$/.test(arg.revision));
  if(arg.action==="quality")return only("path","offset") && typeof arg.path==="string" && /\.md$/i.test(arg.path);
  if(arg.action==="schedule")return only("path","from","through","hours","silent","rest","dailyLimit","focus","offset") && validSchedule(arg);
  if(arg.action==="coverage")return only("path","offset");
  if(arg.action==="impact")return only("path","offset");
  if(arg.action!=="cite")return false;
  return only("path","sourceId","claim","origin","scope","part","page","heading","time","output","section") &&
    (!!arg.path!==!!arg.sourceId) && (!("sourceId" in arg) || typeof arg.sourceId==="string" && /^[\w-]{1,96}$/.test(arg.sourceId)) &&
    safeText(arg.claim,220) && origins.includes(arg.origin) &&
    (!("scope" in arg) || scopeFlags.includes(arg.scope)) && (!("part" in arg) || studyParts.includes(arg.part)) &&
    (!("heading" in arg) || safeText(arg.heading,180)) && (!("time" in arg) || Number.isFinite(arg.time) && arg.time>=0) &&
    ["time","page","heading"].filter(k=>k in arg).length<=1 && (!("section" in arg) || arg.output && safeText(arg.section,180)) &&
    (!("output" in arg) || safeText(arg.output,1024));
}

module.exports = { studyActions, studyFields, studyHelp, validStudyAction };
