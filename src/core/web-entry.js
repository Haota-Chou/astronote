"use strict";

const { labelText, safeLink, sensitive, sensitiveLabel } = require("./web-browse.js");

function entryUrl(raw, typed = false, documents = false) {
  if (typeof raw !== "string" || raw.length > 2048 || !/^https?:\/\//i.test(raw) ||
      /[\s\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(raw)) return null;
  try {
    const url = new URL(raw), host = url.hostname;
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
    if (!typed || !loopback) {
      if ((!typed && (url.protocol !== "https:" || url.port)) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ||
          /(?:^|\.)(?:local|lan|localhost|localdomain|home|internal|intranet|arpa|onion|invalid|nip\.io|sslip\.io)$/i.test(host)) return null;
    }
    if (sensitive.test(host) || /(?:^|\.)(?:idp|passport|sso|accounts|auth|wallet|bank|safelinks)\./i.test(host) ||
        /\/(?:sso|signin|logon|checkout|unsubscribe|billing|oauth2?|redirect|password)(?:[./?#]|$)/i.test(url.pathname) ||
        !documents && /\/download(?:[./?#]|$)/i.test(url.pathname)) return null;
    return safeLink(url.origin + "/?entry-validation", url.href, documents);
  } catch (_) { return null; }
}

function normalized(value) {
  return labelText(value).normalize("NFKC").toLowerCase().replace(/[\s《》〈〉【】"'“”‘’「」.,，。、:：()（）·_-]/g, "");
}

// Return choices to the model. Ranking is solely for keeping a bounded
// response useful; neither a particular grammar nor an exact title is needed.
function localMatches(query, rows) {
  const term = normalized(query);
  const tokens = new Set(query.toLowerCase().match(/[a-z0-9]+|\p{Script=Han}/gu) || []);
  const selected = new Map();
  for (const row of rows) {
    if (!row?.url || selected.has(row.url)) continue;
    const title = labelText(row.title);
    if (title.length > 180 || /[?&#]\w+=|:\/\//.test(title)) continue;
    const name = normalized(title + " " + new URL(row.url).hostname);
    const shared = Array.from(tokens).filter(token => name.includes(token));
    const rank = name.includes(term) && term ? 3 : term.includes(normalized(title)) && title ? 2 : shared.length / Math.max(1,tokens.size);
    if (rank > 0) selected.set(row.url, { row, rank });
  }
  return [...selected.values()].sort((a,b) => b.rank - a.rank).slice(0,12).map(hit => hit.row);
}

function listEntries(rows, query, documents = false, offset = 0, count = 32) {
  const available = new Map();
  for (const row of rows) {
    const title = labelText(row?.title);
    if (!title || title.length > 180 || /[?&#]\w+=|:\/\//.test(title) || sensitiveLabel(title,documents,row.url)) continue;
    const url = entryUrl(row.url, true, documents);
    if (!url || available.has(url)) continue;
    available.set(url, { ...row, title, url });
  }
  const all = Array.from(available.values());
  return (query ? localMatches(query, all) : all).slice(offset,offset+count);
}

function noteEntries(source, documents = false) {
  // Limit work to the visible note. Ignore code samples, images and comments.
  const result = [];
  const text = source.slice(0, 128000).replace(/^(?:~{3,}|\x60{3,})[^\n]*\n[\s\S]*?(?:^(?:~{3,}|\x60{3,}).*$|(?![\s\S]))/gm, "")
    .replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%|\x60[^\x60\n]*\x60/g, "");
  const links = /(?<!!)\[([^\]\n]{1,160})\]\(\s*<?(https?:\/\/[^\s<>)]+)>?(?:\s+"[^"\n]*")?\s*\)|(?:^|\s)<?(https?:\/\/[^\s<>)，。；]+)>?/gi;
  for (const m of text.matchAll(links)) {
    const url = entryUrl(m[2] || m[3], false, documents);
    if (url && !sensitiveLabel(m[1] || "",documents,url)) result.push({ title: m[1] || new URL(url).hostname, url });
    if (result.length >= 160) break;
  }
  return result;
}

function searchAddress(query) {
  return "https://www.bing.com/search?q=" + encodeURIComponent(query);
}

function isSearch(url, query) {
  try {
    const u = new URL(url);
    return /^https:\/\/(?:www|cn|global)\.bing\.com$/.test(u.origin) && u.pathname === "/search" &&
      !u.username && !u.password && u.searchParams.get("q") === query;
  } catch (_) { return false; }
}

function searchEntry(row, documents = false) {
  try {
    let destination = new URL(row.url);
    if (destination.pathname.startsWith("/ck/")) {
      if (!/^https:\/\/(?:www|cn|global)\.bing\.com$/.test(destination.origin) || destination.pathname !== "/ck/a") return null;
      const encoded = destination.searchParams.get("u");
      if (!/^a1[A-Za-z0-9_-]{8,2800}={0,2}$/.test(encoded || "")) return null;
      const binary = atob(encoded.slice(2).replace(/-/g, "+").replace(/_/g, "/"));
      destination = new URL(decodeURIComponent(Array.from(binary, c => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")).join("")));
    }
    if (/(^|\.)bing\.com$/i.test(destination.hostname)) return null;
    const url = entryUrl(destination.href, false, documents);
    const title = labelText(row.title);
    if (!url || !title || /[?&#]\w+=|:\/\//.test(title)) return null;
    const snippet = labelText(row.snippet).slice(0, 260);
    return { title: title.slice(0, 180), url, ...(snippet && !/[?&#]\w+=|:\/\//.test(snippet) ? { snippet } : {}) };
  } catch (_) { return null; }
}

module.exports = { entryUrl, isSearch, listEntries, localMatches, noteEntries, searchAddress, searchEntry };
