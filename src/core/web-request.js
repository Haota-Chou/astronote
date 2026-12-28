"use strict";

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

function foregroundHint(action,language,failed) {
  if (failed) return "Current tab read failed. State what could not be verified. Stop at login or protected content.";
  const zh = language === "zh" || language === "zh-Hant";
  if (action === "inspect") return zh
    ? "已检查前台网页，控件和选项在消息中。用户只问有哪些选项时直接列出，不要反过来要求用户选择，也不要更改页面。"
    : "The current controls have already been inspected. If asked what options are available, list them directly. Do not present a choice or change anything.";
  return zh
    ? "已按用户要求读取前台网页。用消息中的网页原文回答，逐项核对名称、数值和单位。只有需要更多信息时才继续浏览。"
    : "The current page has already been read. Answer from the supplied text. Match each value to its exact label and units. Browse further only if necessary.";
}

module.exports = { asksForPage, directPageRequest, foregroundHint };
