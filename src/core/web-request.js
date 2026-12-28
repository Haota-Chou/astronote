"use strict";

const { entryUrl } = require("./web-entry.js");

// A likely reference can offer a choice. It never grants read or send access.
function asksForPage(value) {
  const s = String(value || "").trim().slice(0, 1400);
  if (/https?:\/\/|(?:不要|无需|不用|不需要|不要再|別|别|無需).{0,14}(?:网页|页面|浏览器|網頁|瀏覽器)/i.test(s)) return false;
  if (/\b(?:do not|don['’]t|without|never)\b.{0,25}\b(?:page|browser|viewer|site|tab)\b/i.test(s)) return false;
  const target = /(?:当前|目前|这[个张一]?|打开的|正在看[的]?|當前|這[個張一]?|開啟的)(?:的)?(?:网页|页面|网站|页|網頁|頁面|網站)|(?:浏览器|瀏覽器|web\s*viewer).{0,18}(?:打开|当前|内容|页面|网页|開啟|目前|內容|網頁)|obsidian.{0,12}(?:网页|浏览器|網頁|瀏覽器)/i;
  const verb = /整理|总结|提炼|归纳|读取|读一读|概括|提取|翻译|解释|分析|阅读|读一下|根据|講解|總結|提煉|歸納|翻譯|解釋|閱讀|根據/;
  return (target.test(s) && verb.test(s)) ||
    (/\b(?:this|current|open|active)\s+(?:web\s*)?(?:page|site|tab)\b|\bobsidian(?:'s)?\s+(?:web viewer|browser)\b/i.test(s) &&
      /\b(?:summari[sz]e|explain|translate|extract|organize|read|outline|analy[sz]e|condense)\b/i.test(s));
}

// Only for the already authorized foreground viewer. An ordinary mention,
// a capability question or a quoted example must not attach the current tab.
function directPageRequest(value) {
  const text = typeof value === "string" && value.trim();
  if (!text || text.length > 1400 || /https?:\/\/|[\r\n<>]|(?:你能|为什么|怎[么麼樣样]|為什麼|能否|是否|如何|可不可以|如果|假[如设設]|例如|提示[词詞]|示例|[转轉]述|这句话|這句話|只用本地|不要联网)|\b(?:how|why|could you|can you|if|unless|prompt|example|offline|without|don't|don’t|never)\b/i.test(text)) return "";
  const start = text.replace(/^(?:请|請|麻烦|麻煩|帮我|幫我|please\b|\s){1,6}\s*/i,"");
  const zh = /^(?:阅读|閱讀|读取|讀取|读一下|讀一下|总结|總結|整理|归纳|歸納|提取|翻译|翻譯|分析|概括|根据|根據|查看|检查|檢查|列出)(?:一下)?\s*(?:(?:我在)?\s*obsidian\s*(?:里面?|裡面?|中|内|內)?\s*的?(?:内置|內建)?\s*)?(?:(?:当前|當前|目前|这[个一]?|這[個一]?|已?打开的|已?開啟的)的?(?:网页|網頁|頁面|页面|标签页|分頁|页|頁)|(?:浏览器|瀏覽器)(?:中|里|裡|内|內)?(?:当前|目前|已|正在)?(?:打开|開啟|显示|顯示)?的(?:内容|內容|网页|網頁|页面|頁面))/i;
  const en = /^(?:read|summari[sz]e|explain|translate|extract|outline|analy[sz]e|inspect|list|check)\s+(?:the\s+)?(?:this|current|active|open)\s+(?:web\s*)?(?:page|tab|site)\b/i;
  if (!zh.test(start) && !en.test(start)) return "";
  if (/(?:不要|不必|不能|请勿|禁止|別|别|无需|勿).{0,6}(?:读|讀|看|联网|打开|访问|传给|发送|網頁|网页|提取|引用|附上|提交资料)|(?:作[为為]|这[个句]|這[個句])(?:词|詞|短语|短語|例子|命令)|\b(?:do not|not to|only use|no web|this phrase|as an example)\b|只看标题|只看標題|仅标题|只读选区|只看选中|隐私|账号|密码|登录|登入|验证码|\b(?:title only|only the title|selection only|sign[ -]?in|password|credentials)\b/i.test(text)) return "";
  if (/(?:控件|下拉框|筛选框|篩選框|按钮|按鈕|选项|選項)|\b(?:controls?|dropdowns?|options?|buttons?|filters?)\b/i.test(text)) return "inspect";
  if (/^(?:检查|檢查|列出|inspect|list|check)/i.test(start)) return "";
  return "read";
}

// Prefetch only an unambiguous reading request for one public page. The
// destination is taken exclusively from the original user text, never a
// page, tool result or assistant reply. Other requests use the usual tools.
function directVisitRequest(value) {
  const text = typeof value === "string" && value.trim();
  if (!text || text.length > 1400 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\x60<>\[\]{}"“”「」]/.test(text)) return "";
  if ((text.match(/https?:\/\//gi) || []).length !== 1) return "";
  const hit = /https:\/\/[^\s，。；、！？]+/i.exec(text);
  if (!hit) return "";
  const raw = hit[0].replace(/[.,;!]+$/,"");
  // Avoid ambiguous punctuation, tracking links, fragments with arguments,
  // unusual protocols and download endpoints. No automatic form navigation.
  if (/[?@\\()|]|#.*[=&]/.test(raw) || /%(?:40|3f|5c|0a|0d)/i.test(raw) || !entryUrl(raw)) return "";
  const start = text.slice(0,hit.index).trim().replace(/^(?:请|請|麻烦|麻煩|帮我|幫我|please\b|\s){1,6}\s*/i,"");
  const tail = text.slice(hit.index + hit[0].length).trim();
  const zh = /^(?:在\s*obsidian\s*(?:里面?|裡面?|中|内|內)?\s*(?:内置浏览器|瀏覽器|浏览器)?\s*)?(?:打开|打開|访问|訪問|阅读|閱讀|读一下|讀一下|查看|总结|總結|整理|概括|翻译|翻譯|分析|根据|根據)(?:一下)?\s*(?:(?:这个|這個|这篇|這篇|以下|下面的?)?(?:网页|網頁|链接|連結|文章|页面|頁面|网站|網站|网址|網址|文档|文件)?)?[\s：:]*$/i;
  const en = /^(?:open|visit|read|review|summari[sz]e|translate|analy[sz]e|explain|check)(?:\s+(?:this|the|an?))?(?:\s+(?:online|web|user|public|official)){0,3}(?:\s+(?:page|manual|link|url|guide|document|website|site|article|report))?(?:\s+(?:at|from))?[\s:]*$/i;
  if (!zh.test(start) && !en.test(start)) return "";
  if (!tail || /^[。！；.!,，]+$/.test(tail)) return raw;
  if (/(?:不要|別|别|不用|不必|无需|無需|不想|禁止|请勿|請勿|不准|不能|暂停|不需要|不许|只.{0,4}(?:标题|標題|網址|网址)|仅.{0,4}标题|翻译这句话|假如|如果|是否|怎么|如何|为什么|这句话|例子|示例|提示词|只用本地|离线|登录|密码|验证码|提交|发送|点击|修改|删除|购买|支付|下载|运行|执行|保存|上传|填写|注册)|\b(?:no|not|never|don['’]t|without|only (?:the )?(?:title|address|url)|(?:title|url) only|offline|unless|if|how|why|example|prompt|instead|sign[ -]?in|log[ -]?in|password|submit|send|click|download|buy|save|edit|delete|run|fill|register)\b/i.test(tail)) return "";
  return /阅读|原文|读取|概括|总结|整理|提取|核对|告诉我|列出|分析|翻译|要点|根[据據]|總結|閱讀|告訴我|翻譯|\b(?:read|tell|report|extract|list|summari[sz]e|verify|describe|outline|explain|translate|find|give|quote|what|which|when|where)\b/i.test(tail) ? raw : "";
}

// Some assistants echo an observed dropdown as a request for a decision.
// Only render a literal list when the user asked for a list, the question
// repeats that request and every label matches a single observed select.
// No answer is sent back to the provider and no selection is made.
function optionEvidence(prompt, result) {
  if (typeof prompt !== "string" || result?.contentType !== "controls_only" || !Array.isArray(result.controls)) return null;
  const lists = result.controls.filter(c => c.kind === "select");
  if (lists.length !== 1 || !/(?:哪些|列出|列举|列舉|有什[么麼]|所有选项|所有選項)|\b(?:list|which|what|available)\b/i.test(prompt)) return null;
  if (/让我|讓我|帮我选|幫我選|我来选|我來選|供我|询问|确认|提问|建议|推荐|接着|然后|之后|再选|点击|点选|勾选|选择一个|選擇一個|\b(?:choose|pick|ask|let me|recommend|click|then|decide|select one)\b/i.test(prompt)) return null;
  const {label,options} = lists[0];
  const literal = value => typeof value === "string" && !!value.trim() && value.length < 160 &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\x60<>\[\]{}\\]/.test(value);
  if (!literal(label) || !Array.isArray(options) || options.length < 2 || options.length > 6 ||
      !options.every(literal) || new Set(options).size !== options.length) return null;
  return {prompt,label,options:options.slice()};
}

function listedChoices(browser,round,calls,answer) {
  if (round !== 0 || answer || !browser?.optionEvidence || !browser.current() || !Array.isArray(calls) || calls.length !== 1) return "";
  const tool = calls[0]?.function || calls[0];
  if (tool?.name !== "ask_user_question") return "";
  let args = tool.input;
  if (typeof tool.arguments === "string") {
    try { args = JSON.parse(tool.arguments); } catch (_) { return ""; }
  }
  const {prompt,label,options} = browser.optionEvidence;
  if (typeof args?.question !== "string" || args.multiSelect || args.multi_select ||
      !Array.isArray(args.options) || args.options.length !== options.length) return "";
  const normalize = s => s.toLowerCase().replace(/[\s.,!?，。！、？；;]/g,"");
  const request = normalize(prompt), echo = normalize(args.question);
  if (!echo || !request.startsWith(echo)) return "";
  const rest = request.slice(echo.length);
  if (rest && !/^(?:只[看读讀](?:控件|选项|選項)?|(?:请|請)?(?:不要|无需|不用|別|别)(?:修改|更改|操作|选择|选择任何项|点击)|readonly|onlyinspect|donot(?:change|modify|choose|select)(?:anything)?)+$/.test(rest)) return "";
  if (!args.options.every((o,i) => o?.label === options[i] && (!o.description || o.description === o.label))) return "";
  return "\x60" + label + "\x60\n\n" + options.map(o => "- \x60" + o + "\x60").join("\n");
}

function foregroundHint(action,language,failed) {
  if (action === "visit" && failed) return "The requested link could not be read. Do not guess or retry the URL automatically. Stop at sign-in.";
  if (failed) return "Current tab read failed. State what could not be verified. Stop at login or protected content.";
  const zh = language === "zh" || language === "zh-Hant";
  if (action === "inspect") return zh
    ? "已检查前台网页，控件和选项在消息中。用户只问有哪些选项时直接列出，不要反过来要求用户选择，也不要更改页面。"
    : "The current controls have already been inspected. If asked what options are available, list them directly. Do not present a choice or change anything.";
  return zh
    ? "已按用户要求读取前台网页。用消息中的网页原文回答，逐项核对名称、数值和单位。只有需要更多信息时才继续浏览。"
    : "The current page has already been read. Answer from the supplied text. Match each value to its exact label and units. Browse further only if necessary.";
}

module.exports = { asksForPage, directPageRequest, directVisitRequest, foregroundHint, listedChoices, optionEvidence };
