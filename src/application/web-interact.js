"use strict";

const { sensitive, labelText } = require("../core/web-browse.js");
const { captureViewer, controlDispatch, controlProbe } = require("../infrastructure/web-controls.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { tr } = require("../i18n/index.js");

function interactivePage(view,session,prompt,report,navigate) {
  const refs = new Map();
  let source, epoch, sequence = 0;
  const clear = () => { source = null; refs.clear(); };
  const stale = () => ({error:"The page or control changed. Inspect again. Never retry a submission automatically."});

  async function inspect(page,query) {
    clear();
    const result = await controlProbe(view,page,session.signal,"inspect");
    if (!session.current() || !samePage(page,currentPage(view))) return stale();
    if (!Array.isArray(result?.rows) || !Number.isFinite(result.epoch)) return {error:"Controls unavailable. Stop at sign-in or protected fields."};
    source = page;
    epoch = result.epoch;
    const seq = ++sequence;
    const controls = [];
    const term = query?.trim().toLowerCase();
    let size = 0;
    for (const item of result.rows.slice(0,350)) {
      const label = labelText(item?.label);
      if (!label || label !== item.label || label.length > 160 || !Number.isSafeInteger(item.id) || !Number.isSafeInteger(item.form) ||
          !["field","search","button","details","tab","radio","checkbox","select","submit"].includes(item.kind) ||
          typeof item.simpleSearch !== "boolean" || typeof item.destination !== "string" ||
          item.destination && !/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(item.destination)) continue;
      if (term && !label.toLowerCase().includes(term)) continue;
      let options;
      if (item.kind === "select") {
        options = Array.isArray(item.options) ? item.options.filter(o => typeof o === "string" && o.length <= 160).slice(0,80) : [];
      }
      const ref = "a" + seq + "-" + (controls.length + 1);
      const control = {ref,label,kind:item.kind,...(item.form ? {form:item.form} : {}),...(options ? {options} : {}),
        ...(typeof item.checked === "boolean" ? {checked:item.checked} : {})};
      if ((size += JSON.stringify(control).length) > 22000 || controls.length >= 80) break;
      refs.set(ref,{id:item.id,kind:item.kind,label,form:item.form,destination:item.destination,simpleSearch:item.simpleSearch});
      controls.push(control);
    }
    report(tr("Page controls","网页控件"));
    return {host:page.host,controls,contentType:"controls_only",hint:"Use the exact ref. For a form, submit once on its button with fields. Inspect again after each action."};
  }

  async function call(arg) {
    const page = currentPage(view);
    if (!page || !session.current()) return stale();
    if (arg.action === "inspect") return inspect(page,arg.query);
    if (arg.action === "capture") {
      if (!session.reserveImage()) return {error:"Use the existing page images or read the text."};
      const image = await captureViewer(view,page,session.signal);
      if (!image || !session.current()) return {error:"No image. Only a visible page without protected fields or embedded frames can be captured."};
      report(tr("View page image","查看网页画面"),true);
      return {host:page.host,contentType:"visible_page_image",image};
    }
    const {action} = arg;
    const target = refs.get(arg.ref);
    if (!target || !samePage(source,page)) return stale();
    const {kind,label} = target;
    if (action === "click" && ["select","field","search"].includes(kind) || action === "select" && kind !== "select" ||
        action === "fill" && !["field","search"].includes(kind) || action === "submit" &&
        (arg.text ? kind !== "search" || !target.form : !["submit","button"].includes(kind))) {
      return {error:"Use a compatible action for this control."};
    }
    const fields = arg.text ? [{target,text:arg.text}] : (arg.fields || []).map(f => ({target:refs.get(f.ref),text:f.text}));
    if (fields.some(f => !f.target || f.target !== target && (!target.form || target.form !== f.target.form))) return stale();
    const args = {epoch,action,target,fields};
    clear();
    const valid = () => session.current() && samePage(page,currentPage(view));
    if (await controlProbe(view,page,session.signal,"check",args) !== true || !valid()) return stale();
    const search = kind === "search" && !sensitive.test(label) && arg.text && arg.text.length <= 160 && prompt.toLowerCase().includes(arg.text.toLowerCase()) &&
      (action === "fill" || target.simpleSearch) && !/[\n@\\]|:\/\/|\d{9,}|[a-z\d_-]{32,}/i.test(arg.text);
    const reversible = !sensitive.test(label) && !fields.some(f => sensitive.test(f.text)) && (
      !target.form && action === "click" && (kind === "details" || kind === "tab" ||
        /^(?:展开|收起|显示更多|加载更多|上[一个]?页|下[一个]?页|筛选|排序|切换视图|过滤|更多结果|expand|collapse|show more|load more|filter|sort|previous|next)(?:$|[ ·:：])/i.test(label)) ||
      !target.form && action === "select" && /筛选|排序|分类|按.+排|过滤|语言|filter|sort|categor|language|order by/i.test(label)
    );
    const needsConfirmation = !search && !reversible;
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
      });
      if (!ok) return {error:"Not approved. Do not retry or use another tool."};
    }
    if (!valid() || await controlProbe(view,page,session.signal,"check",args) !== true || !valid()) return stale();
    const dispatched = await navigate(page,() => controlDispatch(view,page,session.signal,args));
    if (!dispatched) return {error:"Cannot verify dispatch. Do not repeat the action. Check the visible state."};
    report(title);
    return {status:"dispatched",action,host:page.host,hint:"Read or inspect the result. Dispatch does not prove the site accepted a change. Do not repeat automatically."};
  }

  return {call,clear};
}

module.exports = { interactivePage };
