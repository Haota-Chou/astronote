"use strict";

const { problem } = require("../core/viewer.js");
const { isolated } = require("../infrastructure/viewer-runtime.js");
const { delay, within } = require("../infrastructure/viewer-time.js");

function settledPage() {
  if (document.readyState==="loading") return false;
  return new Promise(resolve=>{
    let idle;
    const observer=new MutationObserver(reset);
    const done=()=>{
      clearTimeout(idle);clearTimeout(limit);observer.disconnect();resolve(true);
    };
    const limit=setTimeout(done,1000);
    function reset() { clearTimeout(idle);idle=setTimeout(done,110); }
    observer.observe(document.documentElement,{attributes:true,childList:true,characterData:true,subtree:true});
    reset();
  });
}

async function stablePage(session,resolve) {
  const signal=session.signal,deadline=Date.now()+6500;
  do {
    const page=resolve();
    if (page?.guest?.isConnected && !page.guest.isLoadingMainFrame?.()) {
      const ok=await within(signal,1600,()=>isolated(page.guest,"("+settledPage.toString()+")()"));
      if (ok && page.guest===resolve()?.guest && page.guest.getURL()===page.url) return true;
    }
  } while(session.current() && Date.now()<deadline && await delay(signal,100));
  return false;
}

// One caller owns a batch. Every step still passes the same operation,
// foreground, grant, spending and denial checks as a single call.
async function runBatch(steps,call,session,resolve) {
  const results=[],pictures=[];
  const finish=(issue,at)=>({
    ...(issue || {status:"completed"}),completed:results.filter(r=>!r.error).length,
    ...(at ? {stoppedAt:at} : {}),results,
    ...(pictures.length ? {image:pictures[0],...(pictures.length>1 ? {images:pictures} : {})} : {})
  });
  let used=0;
  for (const [i,args] of steps.entries()) {
    if (!session.current()) return finish(problem("stopped"),i+1);
    const reply=await call(args);
    if (!reply || !session.current()) return finish(problem("stopped"),i+1);
    const {image,images,...row}=reply;
    const step={...row,step:i+1,action:args.action};
    if (image) {
      step.picture=pictures.length+1;
      pictures.push(...(images || [image]));
    }
    results.push(step);
    if (row.error) return finish({error:row.error,code:row.code || "step_failed"},i+1);
    used+=JSON.stringify(step).length;
    if (i+1===steps.length) continue;
    if (used>65000) return finish({error:"Batch result is large. Continue at stoppedAt with the remaining steps.",code:"partial"},i+2);
    if (["click","double_click","press","fill","select","submit","hover","scroll","drag","open","visit","navigate","back","forward","reload"].includes(args.action) &&
        !await stablePage(session,resolve)) return finish(problem(session.current() ? "network_timeout":"stopped"),i+2);
  }
  return finish();
}

function installBatch(session,valid,resolve) {
  const single=session.call;
  let owner=false;
  session.call=async input=>{
    if (owner) return {error:"Wait for the current browser operation."};
    if (input?.action!=="batch" || !valid(input)) return single(input);
    if (!session.current()) return problem("stopped");
    owner=true;
    try { return await runBatch(input.steps,single,session,resolve); }
    finally { owner=false; }
  };
}

module.exports={installBatch,runBatch,stablePage};
