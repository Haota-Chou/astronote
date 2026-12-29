"use strict";

const { sensitive, labelText } = require("../core/web-browse.js");
const { captureViewer } = require("../infrastructure/viewer-image.js");
const { surfaceProbe } = require("../infrastructure/viewer-surface.js");
const { entryUrl } = require("../core/web-entry.js");
const { publicLocation, problem } = require("../core/viewer.js");
const { mainLeaf } = require("../infrastructure/web-viewer.js");
const { controlDispatch, controlProbe } = require("../infrastructure/web-controls.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { tr } = require("../i18n/index.js");

function interactivePage(view,session,prompt,report,navigate,open) {
  const refs = new Map(), attempts = new Set();
  let shot,serial = 0;
  let source, epoch, sequence = 0;
  const clear = () => { shot = source = null; refs.clear(); };
  const stale = () => ({...problem("stale_element"),error:"The page or control changed. Inspect again. Never retry a submission automatically."});

  async function inspect(page,arg) {
    clear();
    const result = await controlProbe(view,page,session.signal,"inspect",arg);
    if (!session.current() || !samePage(page,currentPage(view))) return stale();
    if (!Array.isArray(result?.rows) || !Number.isFinite(result.epoch)) return problem(result?.code || "loading");
    source = page;
    epoch = result.epoch;
    const seq = ++sequence;
    const controls = [];
    let scanned = 0;
    let size = 0;
    for (const item of result.rows) {
      scanned++;
      const label = labelText(item?.label);
      if (!label || label !== item.label || label.length > 160 || !Number.isSafeInteger(item.id) || !Number.isSafeInteger(item.form) ||
          !["link","field","search","button","details","tab","radio","checkbox","select","submit"].includes(item.kind) ||
          typeof item.simpleSearch !== "boolean" || typeof item.destination !== "string" ||
          item.destination && !/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(item.destination)) continue;
      const href = item.kind === "link" && entryUrl(item.href,new URL(item.href).origin === new URL(page.url).origin,true);
      if (item.kind === "link" && (!href || sensitive.test(label))) continue;
      let options;
      if (item.kind === "select") {
        options = Array.isArray(item.options) ? item.options.filter(o => typeof o === "string" && o.length <= 160).slice(0,80) : [];
      }
      const ref = "a" + seq + "-" + (controls.length + 1);
      const control = {ref,label,kind:item.kind,frameId:item.frameId,enabled:true,visible:true,rect:item.rect,
        ...(href ? {url:publicLocation(href)} : {}),...(item.expanded ? {expanded:item.expanded === "true"} : {}),...(item.form ? {form:item.form} : {}),...(options ? {options} : {}),
        ...(options && (item.optionsPartial || options.length !== item.options?.length) ? {optionsPartial:true} : {}),
        ...(typeof item.checked === "boolean" ? {checked:item.checked} : {})};
      if ((size += JSON.stringify(control).length) > 22000 || controls.length >= 80) { scanned--; break; }
      refs.set(ref,{id:item.id,node:item.node,frameId:item.frameId,epoch,href,expanded:item.expanded,kind:item.kind,label,form:item.form,destination:item.destination,simpleSearch:item.simpleSearch});
      controls.push(control);
    }
    report(tr("Page controls","网页控件"));
    const offset = (arg.offset || 0)+scanned;
    const hint = session.controlScope ? "Inspection only. Copy labels exactly. Use next for remaining controls." :
      "Use the exact ref. For a form, submit once on its button with fields. Inspect again after each action.";
    return {host:page.host,controls,version:result.version,partial:result.limited || controls.some(c => c.optionsPartial),
      ...(offset < result.total ? {next:{...arg,offset}} : {}),contentType:"controls_only",hint};
  }

  const simple = /^(?:(?:展开|收起|显示更多|加载更多|上[一个]?页|下[一个]?页|筛选|排序|切换视图|过滤|更多结果|展开目录|目录|章节|课程目录|播放列表|下拉菜单|菜单|关闭弹窗|close|expand|collapse|show more|load more|filter|sort|previous|next)(?:$|[ ·:：])|第[0-9一二三四五六七八九十]+[章节讲页])/i;

  async function actionResult(page,action) {
    const current = currentPage(view);
    const state = current && await session.tabs?.state({action:"status"});
    return {status:"dispatched",action,host:page.host,...(state && !state.error ? {after:state} : {}),
      hint:"Dispatch is not acceptance. Verify relevant changes. Never repeat a submission."};
  }

  async function gesture(page,arg) {
    const target = arg.ref && refs.get(arg.ref);
    if (arg.ref && (!target || !samePage(source,page)) ||
        arg.shotId && (!shot || shot.id !== arg.shotId || !samePage(shot.page,page) || performance.now()-shot.at > 30000)) return stale();
    const data = {...arg,target,...(arg.shotId ? {version:shot.version} : {})};
    const check = await surfaceProbe(view,page,session.signal,data);
    if (check.error) return check;
    if (arg.action === "scroll") { clear(); return check; }
    const safe = arg.action === "hover" || (arg.action === "press" && !["Space","Enter"].includes(arg.key)) ||
      arg.action === "click" && !sensitive.test(check.label) && (simple.test(check.label) || check.expanded || ["tab","summary"].includes(check.role));
    const title = tr("Click control","点击控件");
    if (!safe) {
      const ok = await session.confirm({title,target:page.host,detail:[arg.action,arg.key,check.label].filter(Boolean).join(" · "),
        approve:tr("Allow once","允许一次"),danger:sensitive.test(check.label)},page);
      if (!ok) return problem("denied");
    }
    clear();
    if (!session.current()) return problem("stopped");
    const dispatched = await navigate(page,async () => {
      const r = await surfaceProbe(view,page,session.signal,{...data,apply:true,node:check.node,label:check.label,checkedVersion:check.version});
      return r.status === "dispatched";
    });
    if (!dispatched) return stale();
    report(title);
    return actionResult(page,arg.action);
  }

  async function call(arg) {
    const page = currentPage(view);
    if (!page || !session.current()) return stale();
    if (arg.action === "frames" || arg.action === "tree") {
      const info = await surfaceProbe(view,page,session.signal,arg);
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
    if (action === "click" && ["select","field","search"].includes(kind) || action === "select" && kind !== "select" ||
        action === "fill" && !["link","field","search"].includes(kind) || action === "submit" &&
        (arg.text ? kind !== "search" || !target.form : !["submit","button"].includes(kind))) {
      return {error:"Use a compatible action for this control."};
    }
    const fields = arg.text ? [{target,text:arg.text}] : (arg.fields || []).map(f => ({target:refs.get(f.ref),text:f.text}));
    if (fields.some(f => !f.target || f.target !== target && (!target.form || target.form !== f.target.form))) return stale();
    const args = {epoch,action,target,fields};
    clear();
    const valid = () => session.current() && samePage(page,currentPage(view));
    if (await controlProbe(view,page,session.signal,"check",args) !== true || !valid()) return stale();
    if (kind === "link") return action === "click" ? open({url:target.href}) : problem("restricted");
    const search = kind === "search" && !sensitive.test(label) && arg.text && arg.text.length <= 160 && prompt.toLowerCase().includes(arg.text.toLowerCase()) &&
      (action === "fill" || target.simpleSearch) && !/[\n@\\]|:\/\/|\d{9,}|[a-z\d_-]{32,}/i.test(arg.text);
    const reversible = !sensitive.test(label) && !fields.some(f => sensitive.test(f.text)) && (
      !target.form && action === "click" && (kind === "details" || kind === "tab" || target.expanded != null || simple.test(label) ||
        /^(?:展开|收起|显示更多|加载更多|上[一个]?页|下[一个]?页|筛选|排序|切换视图|过滤|更多结果|expand|collapse|show more|load more|filter|sort|previous|next)(?:$|[ ·:：])/i.test(label)) ||
      !target.form && action === "select" && /筛选|排序|分类|按.+排|过滤|语言|filter|sort|categor|language|order by/i.test(label)
    );
    const draft = action === "fill" && !sensitive.test(label) && arg.text && prompt.includes(arg.text) &&
      /填写|填入|输入|草稿|type |fill |draft /i.test(prompt) && (!target.destination || target.destination === new URL(page.url).origin);
    const needsConfirmation = !search && !reversible && !draft;
    const once = needsConfirmation && (action === "submit" || kind === "submit" || action === "click");
    const key = JSON.stringify([page.host,target.destination,kind,label,fields.map(f => f.text)]);
    if (once && attempts.has(key)) return problem("submitted");
    const title = action === "submit" || kind === "submit" ? tr("Submit form","提交表单") :
      action === "fill" ? tr("Fill field","填写字段") : action === "select" ? tr("Select option","选择选项") : tr("Click control","点击控件");
    if (needsConfirmation) {
      const values = fields.map(f => f.target.label + "  ·  " + f.text);
      const targetOrigin = target.destination || new URL(page.url).origin;
      const detail = [label,...values];
      if (target.form) detail.push(tr("Check any existing form contents on the page.","请一并核对网页表单中已有的内容。"));
      const ok = await session.confirm({
        title,target:targetOrigin === new URL(page.url).origin ? targetOrigin : page.host + " → " + targetOrigin,
        detail:detail.join("\n"),approve:tr("Allow once","允许一次"),
        danger:/删除|清空|撤销|退订|移除|delete|erase|remove|unsubscribe|destroy/i.test(label)
      },page);
      if (!ok) return {code:"denied",error:"Not approved. Do not retry or use another tool."};
    }
    if (!valid() || await controlProbe(view,page,session.signal,"check",args) !== true || !valid()) return stale();
    if (once) { attempts.add(key); session.unsafeHistory.add(mainLeaf(view)); }
    const dispatched = await navigate(page,() => controlDispatch(view,page,session.signal,args));
    if (!dispatched) return {error:"Cannot verify dispatch. Do not repeat the action. Check the visible state."};
    report(title);
    return actionResult(page,action);
  }

  return {call,clear};
}

module.exports = { interactivePage };
