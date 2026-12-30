"use strict";

const { withInspector } = require("./viewer-bridge.js");
const { sideEffectUrl, webAddress, loopbackOrigin } = require("../core/web-address.js");
const { problem } = require("../core/viewer.js");
const { delay } = require("./viewer-time.js");

function consequential(label) {
  return /(?:^|[^\p{L}])(?:log[\s_-]?(?:out|off)|sign[\s_-]?out|unregister|delete|erase|clear all|empty (?:trash|cart)|destroy|remove|unenroll|unsubscribe|pay|payment|checkout|transfer|withdraw|buy|purchase|place order|submit|upload|publish|send|share|post (?:comment|reply)|save changes|approve|authorize|confirm order)(?:[^\p{L}]|$)|删除|移除|清空|永久清除|注销|登出|退出登录|退订|取消订阅|退课|支付|付款|结算|购买|转账|转帐|提现|提交|交卷|下单|发布|上传|发送|分享|保存更改|授权|打卡|签到|退選|訂購|刪除|轉帳|註銷|送出/iu.test(label);
}

// Some sites submit from otherwise unremarkable controls. Hold outgoing
// requests over the single webContents debugger during this interaction.
// Only use the method and destination. Never inspect bodies or headers.
async function guardInput(session,page,action,invoke) {
  const {signal}=session, here=new URL(page.url).origin;
  const current=()=>!signal.aborted && session.current();
  if (!current()) return problem("stopped");
  return withInspector(page.guest,async bridge=>{
    if (!bridge) {
      // A user's own DevTools connection must not be detached. Form/role,
      // identity, grant and explicit high-risk checks still precede dispatch.
      return {sent:await invoke(),transport:"webContents"};
    }
    const {command}=bridge;
    const pending=new Map(), scopes=new Set();
    let refusal,spent=false,chain=Promise.resolve(),closed=false;
    const finish=(item,pass)=>{
      if (!pending.delete(item.key)) return;
      return command(pass ? "Fetch.continueRequest":"Fetch.failRequest",
        pass ? {requestId:item.id} : {requestId:item.id,errorReason:"BlockedByClient"},item.sid)
        .catch(()=>{refusal ||= problem("stale_element");});
    };
    const cancel=()=>{
      closed=true;
      for (const item of pending.values()) void finish(item,false);
    };
    const check=async(item,method,url)=>{
      if (!current() || closed || refusal) return finish(item,false);
      let dest;
      try { dest=new URL(url); } catch (_) { return finish(item,false); }
      const unsafe=!["GET","HEAD","OPTIONS"].includes(method) || sideEffectUrl(dest);
      const newService=dest.origin!==here && (dest.port || loopbackOrigin(dest) || dest.protocol==="http:");
      if (session.navigation.blocked(dest) || !/^https?:$/.test(dest.protocol) ||
          (unsafe || newService) && !webAddress(dest.origin,true,true)) refusal=problem("restricted");
      if (!refusal && newService) refusal=await session.navigation.authorize(dest.origin);
      if (!refusal && unsafe) {
        if (action.unsafe || spent || !webAddress(dest.href,true,true)) refusal=problem("protected");
        else if (action.approved && dest.origin===(action.destination || here)) spent=true;
        else {
          const ok=await session.confirmRequest?.(page,action.label,method,dest.origin,consequential(action.label));
          if (!ok) refusal=problem("denied");
          else spent=true;
        }
      }
      return finish(item,!refusal && current() && !closed);
    };
    const off=bridge.listen((method,p,sid)=>{
      if (method!=="Fetch.requestPaused") return;
      const item={id:p.requestId,sid,key:(sid || "")+"/"+p.requestId};
      const verb=p.request.method,url=p.request.url;
      pending.set(item.key,item);
      chain=chain.then(()=>check(item,verb,url)).catch(()=>{
        refusal=problem("restricted");return finish(item,false);
      });
    });
    const arm=async sid=>{
      await command("Fetch.enable",{patterns:["Document","XHR","Fetch","Ping","Other"].map(resourceType=>({
        resourceType,requestStage:"Request",urlPattern:"http*://*"
      }))},sid);
      scopes.add(sid);
    };
    signal.addEventListener("abort",cancel,{once:true});
    try {
      await arm();
      if (action.embedded) {
        const targetSessions=[];
        const active=bridge.subtargets ||= new Map();
        const remove=bridge.listen((name,p)=>{
          if (name==="Target.attachedToTarget" && p.targetInfo.type==="iframe") { targetSessions.push(p.sessionId);active.set(p.targetInfo.targetId,p.sessionId); }
        });
        try {
          await command("Target.setAutoAttach",{autoAttach:true,waitForDebuggerOnStart:false,flatten:true,
            filter:[{type:"iframe",exclude:false},{exclude:true}]});
          await delay(signal,36);
          for (const id of targetSessions) await arm(id);
        } finally { remove(); }
      }
      if (!current() || !bridge.valid()) return problem("stopped");
      const sent=await invoke();
      if (current()) await delay(signal,110);
      while (pending.size && current()) await chain;
      if (!current()) return problem("stopped");
      return refusal || {sent,transport:"webContents",submitted:spent};
    } finally {
      signal.removeEventListener("abort",cancel);
      cancel();
      await Promise.all([...scopes].map(sid=>command("Fetch.disable",{},sid).catch(()=>{})));
      off();
    }
  });
}

module.exports={consequential,guardInput};
