"use strict";

const { bookmarkLookup, webDeclined } = require("./web-intent.js");
const { webRequestLimit } = require("./web-request.js");

// Guidance only. The browser still waits for a real call from the model.
// Do not promote text from a note or let a file query become a public query.
function requestsPublicLookup(value) {
  if (typeof value !== "string" || value.length > 1400 || !value.trim() ||
      bookmarkLookup(value) || webDeclined(value) || webRequestLimit(value)) return false;
  const text = value.trim();
  if (/[\r\n\x60<>{}\[\]@"“”「」]|https?:|www\./i.test(text)) return false;
  const viewer = /(?:当前|當前|这[个一]?|這[個一]?|已?打开的|已?開啟的)的?(?:网页|網頁|页|頁|网站|網站|标签|標籤)|前台|浏览器|瀏覽器|链接里|选中|选区/;
  const local = /工作空间|工作区|附件|附图|收藏|[书書][签籤]|我的|我们|本地|本机|本機|筆記|笔记|私有|私人|秘密|本库|内部|内网|邮箱|验证码|密码|账户|账号|登录|登錄|登入|密碼/;
  const limited = /不要|不准|别|勿|等待|批准|先征得|仅搜索|只搜|只[查看要]标题|等确认|先确认|暂时|稍后|不联网|稍等|授权|等同意|不需要|等我|先问|仅列|只列/;
  const indirect = /示范|示例|例子|提示词|怎么|为何|如果|假如|这句话|这段话|如何|能否|为什么/;
  if ([viewer, local, limited, indirect].some(re => re.test(text))) return false;
  if (/\b(?:login|password|private|personal|internal|intranet|vault|bookmarks?|my|our|workspace|local|notes?|attachments?)\b/i.test(text) ||
      /\b(?:already open|open tabs?|(?:this|current|active) (?:web ?)?(?:page|site|tab)|from the page)\b/i.test(text) ||
      /\b(?:examples?|do not|nothing|just search|search only|before|without|prompt|if|how|why|instead|unless|not|don['’]t|wait|ask me|only list|just list)\b/i.test(text)) return false;
  const s = text.replace(/^(?:请|請|麻烦|帮我|先|please\b|\s){1,5}\s*/i,"");
  return /^(?:上网|上網|联网|聯網|在网上|在網上|在线|線上|在互联网上|在公开网页上)(?:帮我)?(?:查|搜|找|檢索|检索)/.test(s) ||
    /^(?:查找|找|搜|打开|访问|查看).{2,65}(?:官方网站|官网|公開網站|官網|官方主页|网站入口|课程主页)/.test(s) ||
    /^(?:search|check|browse) (?:the )?(?:web|internet|websites?|online)\b/i.test(s) ||
    /^(?:look up|find|search for|check) .{2,86}\b(?:online|official (?:website|site|homepage)|on the web)\b/i.test(s);
}

function publicLookupHint(language) {
  return language === "zh" || language === "zh-Hant"
    ? '用 obsidian_browser 查阅公开网页。明确的官网或网址用 visit 直达。需要查找资料时可用 {"name":"obsidian_browser","arguments":{"action":"search","query":"公开关键词"}}，从结果中选择符合请求的条目，再用 {"name":"obsidian_browser","arguments":{"action":"open","ref":"结果编号"}} 打开核实。不要把本地文件检索结果当成网络结果。请只从用户问题提取必要的公开关键词。'
    : 'Use obsidian_browser visit for a known official site or user URL. For discovery use {"name":"obsidian_browser","arguments":{"action":"search","query":"<public terms>"}}. Pick the matching title and call {"name":"obsidian_browser","arguments":{"action":"open","ref":"<returned ref>"}} to verify the original. Workspace search cannot verify a public page. Use only necessary public terms from the question.';
}

// Only advise on a unique literal title match. Never use a snippet, URL,
// or a term invented by the model as the reason to suggest a result.
function publicTitleRef(rows, query, prompt) {
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 10 || typeof query !== "string" ||
      !query || query.length > 160 || typeof prompt !== "string" || prompt.length > 1400) return "";
  if (/第[一二三四五六七八九十\d]|最后一|首条|最前|按顺序|排名|前[几两一二三四五六七八九十\d]|\b(?:first|second|third|last|top|ranked|in order|\d+(?:st|nd|rd|th))\b/i.test(prompt)) return "";
  const norm = v => v.normalize("NFKC").toLowerCase();
  const original = norm(prompt);
  const terms = (norm(query).match(/[\p{L}\p{N}]+/gu) || [])
    .filter(t => original.includes(t) && (/\p{Script=Han}{4}/u.test(t) || /\p{L}{6}/u.test(t)));
  if (!terms.length) return "";
  const contains = (value, t) => /\p{Script=Han}/u.test(t) ? value.includes(t) :
    (value.match(/[\p{L}\p{N}]+/gu) || []).includes(t);
  if (!contains(original,terms[0])) return "";
  const matches = rows.filter(r => {
    if (r?.source !== "search" || typeof r.title !== "string" || r.title.length > 180) return false;
    const title = norm(r.title);
    return terms.some(t => contains(title, t));
  });
  if (matches.length !== 1 || !contains(norm(matches[0].title),terms[0])) return "";
  return typeof matches[0].ref === "string" && /^w[1-9]\d{0,5}-[1-9]\d?$/.test(matches[0].ref) ? matches[0].ref : "";
}

function publicTitleHint(ref,language) {
  if (typeof ref !== "string" || !/^w[1-9]\d{0,5}-[1-9]\d?$/.test(ref)) return "";
  const action = JSON.stringify({ action:"open",ref });
  return language === "zh" || language === "zh-Hant"
    ? "仅有一个标题符合所查名称，尚未核实来源。请用 obsidian_browser 调用 " + action + "，核对网页标题与原文后再回答。"
    : "One title matches the requested terms. This is not a verified source. Call obsidian_browser with " + action + " and check the title and original text before answering.";
}

module.exports = { requestsPublicLookup, publicLookupHint, publicTitleRef, publicTitleHint };
