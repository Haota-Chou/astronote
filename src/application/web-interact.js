"use strict";

const { labelText } = require("../core/web-browse.js");
const { captureViewer } = require("../infrastructure/viewer-image.js");
const { surfaceProbe, dispatchGesture } = require("../infrastructure/viewer-surface.js");
const { entryUrl } = require("../core/web-entry.js");
const { publicLocation, problem } = require("../core/viewer.js");
const { mainLeaf } = require("../infrastructure/web-viewer.js");
const { controlDispatch, controlProbe } = require("../infrastructure/web-controls.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { guardInput, consequential } = require("../infrastructure/input-boundary.js");
const { tr } = require("../i18n/index.js");

function interactivePage(view,session,report,navigate,open,boundPage = () => currentPage(view)) {
  const refs = new Map(), attempts = new Set();
  let shot,serial = 0;
  let source, sequence = 0;
  const clear = () => { shot = source = null; refs.clear(); };
  const actionKey=(page,target,label,form)=>JSON.stringify([page.url,target?.frameId,target?.epoch,
    target?.destination,form && target?.form ? "form-"+target.form : label]);
  const stale = () => ({...problem("stale_element"),error:"The page or control changed. Inspect again. Never retry a submission automatically."});

  async function inspect(page,arg) {
    if (!samePage(source,page)) clear();
    const result = await controlProbe(view,page,session.signal,"inspect",arg,boundPage);
    if (!session.current() || !samePage(page,boundPage())) return stale();
    if (!Array.isArray(result?.rows) || !Number.isFinite(result.epoch)) return problem(result?.code || "loading");
    source = page;
    const epoch = result.epoch;
    const seq = ++sequence;
    const controls = [];
    let scanned = 0;
    let size = 0;
    for (const item of result.rows) {
      scanned++;
      const label = labelText(item?.label);
      if (!label || label !== item.label || label.length > 160 || !Number.isSafeInteger(item.id) || !Number.isSafeInteger(item.form) ||
          !["link","field","search","button","details","tab","radio","checkbox","select","submit"].includes(item.kind) ||
          typeof item.destination !== "string" ||
          item.destination && !entryUrl(item.destination,true,true)) continue;
      const href = item.kind === "link" && entryUrl(item.href,true,true);
      if (item.kind === "link" && !href) continue;
      let options;
      if (item.kind === "select") {
        options = Array.isArray(item.options) ? item.options.filter(o => typeof o === "string" && o.length <= 160).slice(0,80) : [];
      }
      const ref = "a" + seq + "-" + (controls.length + 1);
      const control = {ref,label,kind:item.kind,frameId:item.frameId,enabled:true,visible:true,rect:item.rect,
        ...(href ? {url:publicLocation(href),...(item.download ? {download:true} : {})} : {}),...(item.expanded ? {expanded:item.expanded === "true"} : {}),...(item.form ? {form:item.form} : {}),...(options ? {options} : {}),
        ...(options && (item.optionsPartial || options.length !== item.options?.length) ? {optionsPartial:true} : {}),
        ...(typeof item.checked === "boolean" ? {checked:item.checked} : {})};
      if ((size += JSON.stringify(control).length) > 22000 || controls.length >= 80) { scanned--; break; }
      if (refs.size>=1400) refs.delete(refs.keys().next().value);
      refs.set(ref,{unsafeForm:item.unsafeForm,method:item.method,id:item.id,node:item.node,frameId:item.frameId,epoch,href,download:item.download,expanded:item.expanded,kind:item.kind,label,form:item.form,destination:item.destination});
      controls.push(control);
    }
    report(tr("Page controls","网页控件"));
    const offset = (arg.offset || 0)+scanned;
    const hint = "Use the exact ref. For a form, submit once on its button with fields. Reuse refs while the page and control identity are unchanged.";
    return {host:page.host,controls,version:result.version,partial:result.limited || controls.some(c => c.optionsPartial),
      ...(offset < result.total ? {next:{...arg,offset}} : {}),contentType:"controls_only",hint};
  }

  async function actionResult(page,action,guard) {
    const current = currentPage(view);
    const state = current && await session.tabs?.state({action:"status"});
    return {status:"dispatched",action,host:page.host,...(state && !state.error ? {after:state} : {}),
      hint:guard?.networkGuard===false ? "Inspector unavailable. Native forms guarded, script traffic unverified. Verify state. Never repeat submissions." :
        "Dispatch is not acceptance. Verify relevant changes. Never repeat a submission."};
  }

  async function gesture(page,arg) {
    const target = arg.ref && refs.get(arg.ref);
    if (arg.ref && (!target || !samePage(source,page)) ||
        arg.shotId && (!shot || shot.id !== arg.shotId || !samePage(shot.page,page) || performance.now()-shot.at > 30000)) return stale();
    const data = {...arg,target,...(arg.shotId ? {version:shot.version} : {})};
    const valid=()=>session.current() && samePage(page,currentPage(view));
    const identity=async()=>target && controlProbe(view,page,session.signal,"check",{action:arg.action,epoch:target.epoch,target,fields:[]});
    const initial=await identity();
    if (target && !initial?.ok) return stale();
    const check=await surfaceProbe(view,page,session.signal,data);
    if (check.error || !valid()) return check.error ? check : stale();
    const scroll=arg.action==="scroll";
    const press=arg.action==="press";
    const activates=press ? ["Space","Enter"].includes(arg.key) : !scroll && arg.action!=="hover";
    const submits=activates && (target?.kind==="submit" ||
      press && arg.key==="Enter" && target?.form && ["field","search"].includes(target.kind));
    if (submits && target.unsafeForm) return problem("protected");
    const risk=submits || activates && consequential(check.label);
    const title=submits ? tr("Submit form","提交表单") : tr("Click control","点击控件");
    const key=actionKey(page,target,check.label,submits);
    if (activates && attempts.has(key)) return problem("submitted");
    if (risk) {
      if (target?.destination && target.destination!==new URL(page.url).origin) {
        const denied=await session.navigation.authorize(target.destination);
        if (denied) return denied;
      }
      const ok=await session.confirm({title,target:target?.destination || page.host,detail:[arg.action,arg.key,check.label].filter(Boolean).join(" · "),
        approve:tr("Allow once","允许一次"),danger:consequential(check.label)},page);
      if (!ok) return problem("denied");
      attempts.add(key);
      session.unsafeHistory.add(mainLeaf(view));
    }
    shot=null;
    if (!valid() || target && (await identity())?.stamp!==initial.stamp) return stale();
    const result=await guardInput(session,page,{label:check.label,approved:risk,form:submits ? target.form:0,destination:target?.destination,
      passive:scroll || arg.action==="hover",unsafe:target?.unsafeForm,embedded:check.frameId!=="f0"},permit=>navigate(page,()=>dispatchGesture(view,page,session.signal,data,check,async()=>{
        if (target) {
          const current=await identity();
          if (!current?.ok || current.shape!==initial.shape) return false;
        }
        return valid() && permit();
      })));
    if (result.error) return result;
    if (result.submitted) attempts.add(key);
    if (!result.sent) return stale();
    if (scroll) {
      const after=await surfaceProbe(view,page,session.signal,data);
      if (after.error) return after;
      return {status:"scrolled",frameId:after.frameId,x:after.left,y:after.top,maxY:after.maxY,
        changed:after.top!==check.top || after.left!==check.left};
    }
    report(title);
    return actionResult(page,arg.action,result);
  }

  async function call(arg) {
    const inspection = ["frames","tree","inspect"].includes(arg.action);
    const page = inspection ? boundPage() : currentPage(view);
    if (!page || !session.current() || !samePage(page,boundPage())) return stale();
    if (arg.action === "frames" || arg.action === "tree") {
      const info = await surfaceProbe(view,page,session.signal,arg,boundPage);
      if (!info.error) report(tr("Page controls","网页控件"));
      return info;
    }
    if (arg.action === "inspect") return inspect(page,arg);
    if (arg.action === "capture") {
      const target = arg.ref && refs.get(arg.ref);
      if (arg.ref && (!target || !samePage(source,page))) return stale();
      shot = null;
      if (!session.reserveImage()) return {error:"Image budget reached. Continue in a new segment."};
      const value = await captureViewer(view,page,session.signal,arg,target);
      if (!session.current() || value.error) return value.error ? value : stale();
      if (value.contentType === "visible_page_image") {
        shot = {page,version:value.version,id:"s"+(++serial),at:performance.now()};
        value.shotId = shot.id;
      }
      Object.assign(value,session.rememberImage?.(value.image,{url:page.url,title:page.title || page.host}) || {});
      report(tr("View page image","查看网页画面"),true);
      return value;
    }
    if (arg.shotId || ["hover","double_click","scroll","press","drag"].includes(arg.action)) return gesture(page,arg);
    const {action} = arg;
    const target = refs.get(arg.ref);
    if (!target || !samePage(source,page)) return stale();
    const {kind,label} = target;
    if (action === "select" && kind !== "select" ||
        action === "fill" && !["link","field","search"].includes(kind) || action === "submit" &&
        (arg.text ? kind !== "search" || !target.form : !["submit","button"].includes(kind))) {
      return {error:"Use a compatible action for this control."};
    }
    const fields = arg.text ? [{target,text:arg.text}] : (arg.fields || []).map(f => ({target:refs.get(f.ref),text:f.text}));
    if (fields.some(f => !f.target || f.target !== target && (!target.form || target.form !== f.target.form))) return stale();
    if (fields.some(f=>f.target.epoch!==target.epoch || f.target.frameId!==target.frameId)) return stale();
    const args = {epoch:target.epoch,action,target,fields};
    shot=null;
    const valid = () => session.current() && samePage(page,currentPage(view));
    const before=await controlProbe(view,page,session.signal,"check",args);
    if (!before?.ok || !valid()) return before?.code ? problem(before.code) : stale();
    if (kind === "link") return action === "click" ? open({url:target.href,download:target.download,page}) : problem("restricted");
    const submitting = action==="submit" || kind==="submit";
    if (submitting && target.unsafeForm) return problem("protected");
    const needsConfirmation = submitting || action==="click" && consequential(label);
    const once = needsConfirmation;
    const key = actionKey(page,target,label,submitting);
    if ((once || action==="click") && attempts.has(key)) return problem("submitted");
    const title = action === "submit" || kind === "submit" ? tr("Submit form","提交表单") :
      action === "fill" ? tr("Fill field","填写字段") : action === "select" ? tr("Select option","选择选项") : tr("Click control","点击控件");
    if (needsConfirmation) {
      if (target.destination && target.destination !== new URL(page.url).origin) {
        const denied = await session.navigation.authorize(target.destination);
        if (denied) return denied;
        if (!valid()) return stale();
      }
      const values = fields.map(f => f.target.label + "  ·  " + f.text);
      const targetOrigin = target.destination || new URL(page.url).origin;
      const detail = [label,...values];
      if (target.form) detail.push(tr("Check any existing form contents on the page.","请一并核对网页表单中已有的内容。"));
      const ok = await session.confirm({
        title,target:targetOrigin === new URL(page.url).origin ? targetOrigin : page.host + " → " + targetOrigin,
        detail:detail.join("\n"),approve:tr("Allow once","允许一次"),
        danger:consequential(label)
      },page);
      if (!ok) return {code:"denied",error:"Not approved. Do not retry or use another tool."};
    }
    if (!valid()) return stale();
    const fresh=await controlProbe(view,page,session.signal,"check",args);
    if (!fresh?.ok || before.stamp!==fresh.stamp || !valid()) return stale();
    if (needsConfirmation) args.shape=before.shape;
    if (once) { attempts.add(key); session.unsafeHistory.add(mainLeaf(view)); }
    const result=await guardInput(session,page,{label,approved:once,form:submitting ? target.form:0,destination:target.destination,unsafe:target.unsafeForm,embedded:target.frameId!=="f0"},
      permit=>navigate(page,()=>controlDispatch(view,page,session.signal,args,permit)));
    if (result.error) return result;
    if (result.submitted) attempts.add(key);
    const dispatched=result.sent;
    if (!dispatched) return {error:"Cannot verify dispatch. Do not repeat the action. Check the visible state."};
    report(title);
    return actionResult(page,action,result);
  }

  return {call,clear};
}

module.exports = { interactivePage };
