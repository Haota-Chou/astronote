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

module.exports = { asksForPage };
