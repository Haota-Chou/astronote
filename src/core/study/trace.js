"use strict";

// Out-of-band links for the duration of one call. Do not add private URLs,
// revision material or user-written bodies to the model's response.
const links=new WeakMap();
function rememberOrigin(value,meta) {
  if(value && typeof value==="object")links.set(value,meta);
  return value;
}
function originOf(value) {return links.get(value);}

function onWrite(run,items) {
  if(!run?.observeWrite)return;
  try{run.observeWrite(items);}
  catch(_){run.observationIncomplete=true;}
}

module.exports = { rememberOrigin, originOf, onWrite };
