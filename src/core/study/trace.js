"use strict";

// Out-of-band links for the duration of one call. Do not add private URLs,
// revision material or user-written bodies to the model's response.
const links=new WeakMap();
function rememberOrigin(value,meta) {
  if(value && typeof value==="object")links.set(value,meta);
  return value;
}
function originOf(value) {return links.get(value);}

async function onWrite(run,items) {
  if(!run?.observeWrite)return {};
  try{
    const reports=await run.observeWrite(items);
    if(!reports?.length)return {};
    return {checks:reports.slice(0,12),...(reports.length>12?{additionalChecks:reports.length-12}:{})};
  } catch(_){
    run.observationIncomplete=true;
    return {checksIncomplete:true};
  }
}

module.exports = { rememberOrigin, originOf, onWrite };
