"use strict";

const { dictionaryja } = require("./ja.js");
const { dictionaryko } = require("./ko.js");
const { dictionaryes } = require("./es.js");
const { dictionaryfr } = require("./fr.js");
const { dictionaryde } = require("./de.js");
const { dictionaryzhHant } = require("./zh-Hant.js");
const { getLanguage } = require("obsidian");

// Language choices and their native names are shared by the selector and locale resolver.
const UI_LANGUAGES = Object.freeze({
  en: "English",
  zh: "简体中文",
  "zh-Hant": "繁體中文",
  ja: "日本語",
  ko: "한국어",
  es: "Español",
  fr: "Français",
  de: "Deutsch"
});

const catalogs = {
  "ja": dictionaryja,
  "ko": dictionaryko,
  "es": dictionaryes,
  "fr": dictionaryfr,
  "de": dictionaryde,
  "zh-Hant": dictionaryzhHant,
};

const TRANSLATIONS = {};
const sessionLabels = {};
for (const [language, entry] of Object.entries(catalogs)) {
  sessionLabels[language] = entry.labels;
  Object.defineProperty(TRANSLATIONS, language, { enumerable: true, get: entry.load });
}

function resolveLanguage(preference = "auto") {
  if (Object.hasOwn(UI_LANGUAGES, preference)) return preference;
  const host = (typeof getLanguage === "function" && getLanguage()) ||
    (typeof activeDocument !== "undefined" && activeDocument.documentElement?.lang) ||
    (typeof navigator !== "undefined" && navigator.language) || "en";
  const [base, ...parts] = String(host).trim().toLowerCase().split(/[-_]/);
  if (base === "zh") {
    if (parts.includes("hans")) return "zh";
    return parts.some((part) => ["hant", "tw", "hk", "mo", "cht"].includes(part)) ? "zh-Hant" : "zh";
  }
  return Object.hasOwn(UI_LANGUAGES, base) ? base : "en";
}

// Resolve on load so changing the preference never interrupts a turn or draft.
let uiLanguage = resolveLanguage();

function translatedText(language, en, zh, tables = TRANSLATIONS) {
  if (language === "en") return en;
  if (language === "zh") return zh;
  // Existing Chinese labels can differ for the same English text (e.g. long and short forms).
  if (language === "zh-Hant") return tables[language][zh] ?? zh;
  return tables[language]?.[en] ?? en;
}

function tr(en, zh, ...values) {
  const text = translatedText(uiLanguage, en, zh);
  // Substitute once. A value can contain arbitrary note text, paths or model output.
  return values.length ? text.replace(/\{(\d+)\}/g, (_, index) => String(values[index])) : text;
}

// Recognize generated labels from older sessions even after a language switch.
function labelPattern(en, zh, prefix = (text) => text) {
  const labels = Object.keys(UI_LANGUAGES).map((lang) => prefix(translatedText(lang, en, zh, sessionLabels)));
  return [...new Set(labels)].map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
}

const NEW_CHAT = new RegExp("^(?:" + labelPattern("New chat", "新对话") + ")(?:\\s*(\\d+))?$", "i");

const RUN_FAILED = new RegExp("^(?:" + labelPattern("**Run failed**: {0}", "**执行失败**：{0}",
  (text) => text.slice(0, text.lastIndexOf("**") + 2)) + ")", "i");

const AGY_ERROR = new RegExp("^(?:" + labelPattern("Antigravity status: {0}{1}{2}", "Antigravity 执行状态: {0}{1}{2}",
  (text) => text.split("{0}")[0].trimEnd()) + ")\\s*ERROR", "i");

const UNTITLED_SESSION = new RegExp("^(?:" + labelPattern("Untitled session ({0})", "未命名会话 ({0})",
  (text) => text.split("(")[0].trimEnd()) + ")\\s*\\(", "i");

function conversationTitle(conv) {
  const title = conv?.title || "";
  const placeholder = !conv?.messages?.length && NEW_CHAT.exec(title);
  if (placeholder?.[1]) return tr("New chat {0}", "新对话 {0}", placeholder[1]);
  return !title || placeholder ? tr("New chat", "新对话") : title;
}


function setLanguage(language) { uiLanguage = resolveLanguage(language); }
function getCurrentLanguage() { return uiLanguage; }

module.exports = {
  AGY_ERROR,
  NEW_CHAT,
  RUN_FAILED,
  TRANSLATIONS,
  UI_LANGUAGES,
  UNTITLED_SESSION,
  conversationTitle,
  getCurrentLanguage,
  resolveLanguage,
  setLanguage,
  tr,
};
