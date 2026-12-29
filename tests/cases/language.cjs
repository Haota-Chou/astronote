"use strict";
const { assert, src, test } = require("../fixture.cjs");
const { localizedPlugin, languageSamples } = require("../locales.cjs");

test("language follows the host, supports overrides and keeps existing preferences", async () => {
  const hosts = [
    ["zh", "zh"], ["zh-CN", "zh"], ["zh-Hans-HK", "zh"], ["zh-SG", "zh"],
    ["zh_TW", "zh-Hant"], ["zh-Hant", "zh-Hant"], ["zh-HK", "zh-Hant"], ["zh-MO", "zh-Hant"],
    ["en", "en"], ["fr", "fr"], ["fr-CA", "fr"], ["KO_kr", "ko"], ["ja-JP", "ja"],
    ["de-AT", "de"], ["es-419", "es"], ["it", "en"], [undefined, "en"],
  ];
  for (const [locale, expected] of hosts) {
    const { api } = localizedPlugin(locale);
    assert.equal(api.resolveLanguage(), expected, locale);
    assert.equal(api.resolveLanguage("en"), "en");
    assert.equal(api.resolveLanguage("zh"), "zh");
    assert.equal(api.mergeSettings({ language: "invalid" }).language, "auto");
    assert.equal(api.mergeSettings({}).language, "auto");
  }
  const { plugin, api } = localizedPlugin("zh");
  const old = {
    language: "en",
    activeVendor: "ollama",
    activeWorkspace: "X:\\First",
    vendors: { ollama: { model: "user-model" } },
    permissionMode: "workspace-ask",
    conversationsByVendor: { ollama: [{ id: "z", title: "研究记录", messages: [] }] },
  };
  plugin.loadData = async () => old;
  await plugin.loadSettings();
  assert.equal(plugin.settings.language, "en");
  assert.equal(plugin.settings.activeWorkspace, old.activeWorkspace);
  assert.equal(plugin.settings.vendors.ollama.model, "user-model");
  assert.equal(plugin.settings.permissionMode, "workspace-ask");
  assert.equal(plugin.settings.conversationsByVendor.ollama[0].title, "研究记录");
  assert.equal(api.VENDORS.find((v) => v.id === "doubao").shortLabel, "Doubao");
  assert.equal(api.MODEL_PRESETS.ollama[0].label, "Qwen3 32B (local)");
  plugin.loadData = async () => ({ language: "zh" });
  await plugin.loadSettings();
  assert.equal(api.VENDORS.find((v) => v.id === "doubao").shortLabel, "豆包");
});

test("switching languages preserves saved titles and recognizes both kinds of placeholders", () => {
  const { local, api } = localizedPlugin("en");
  const saved = { title: "新对话 7", messages: [] };
  assert.equal(local.conversationTitle(saved), "New chat 7");
  assert.equal(saved.title, "新对话 7");
  assert.equal(local.conversationTitle({ title: "新对话技巧", messages: [] }), "新对话技巧");
  assert.equal(local.conversationTitle({ ...saved, messages: [{}] }), "新对话 7");
  assert.equal(localizedPlugin("zh").local.conversationTitle({ title: "New chat 2" }), "新对话 2");
  const chats = api.deduplicateLocalConversations([
    { ...saved, id: "a" },
    { title: "New chat", id: "b", messages: [] },
    { title: "New chat design", id: "c", messages: [] },
  ]);
  assert.equal(chats.length, 2);
  assert.equal(chats[1].title, "New chat design");
});

test("both CLI footers round-trip and user strings are never interpolated twice", () => {
  const english = localizedPlugin("en").local;
  const chinese = localizedPlugin("zh").local;
  const prompt = "First {0} $& {1} 研究引用";
  for (const [sender, reader] of [[english, chinese], [chinese, english]]) {
    const withFooter = sender.maybeAppendCliQuestionProtocol(prompt);
    assert.match(withFooter, /mais-question/);
    assert.equal(reader.maybeAppendCliQuestionProtocol(withFooter), withFooter);
    assert.equal(reader.stripCliInjectedFooter(withFooter), prompt);
    assert.equal(reader.cleanSessionTitle(withFooter), prompt);
  }
  assert(english.RUN_FAILED.test("**执行失败**：x"));
  assert(chinese.RUN_FAILED.test("**Run failed**: x"));
  assert(english.AGY_ERROR.test("Antigravity 执行状态: ERROR"));
  assert(chinese.AGY_ERROR.test("Antigravity status: ERROR"));
});

test("localized catalogs keep model origins and tool permissions independent of labels", () => {
  for (const language of ["en", "zh"]) {
    const { api, local } = localizedPlugin(language);
    const catalog = api.getVendorCatalog("ollama", [], ["private-test"], ["synced-test"]);
    assert.equal(catalog.find((m) => m.value === "private-test").isCustom, true);
    assert.equal(catalog.find((m) => m.value === "synced-test").isSynced, true);
    const mode = api.PERMISSION_MODES.find((p) => p.value === "workspace-ask");
    const cli = local.permissionForUi(mode, "codex", {});
    assert.equal(cli.shortLabel, mode.shortLabel);
    assert.match(cli.desc, /Astronote/);
    assert.doesNotMatch(cli.desc,/whole CLI turn|每轮启动/);
    assert.equal(mode.shortLabel, language === "en" ? "Ask to write" : "写前确认");
    assert.equal(api.getToolsForPermissionMode("chat-only").length, 0);
    const tools = api.getAgentToolsForPermissionMode("read-only");
    assert(!tools.some((t) => t.function.name === "write_file"));
    assert(tools.some((t) => t.function.name === "ask_user_question"));
    assert.equal(/[\u4e00-\u9fff]/.test(JSON.stringify(tools)), language === "zh");
  }
});

test("English workspace errors stop the turn before any request", async () => {
  const { plugin, local, api } = localizedPlugin("en");
  plugin.settings = api.mergeSettings({ activeVendor: "ollama", activeWorkspace: "X:\\Offline" });
  const view = new local.MultiAISidebarView({}, plugin);
  view.app = { vault: { adapter: { basePath: "X:\\Vault" } } };
  await assert.rejects(
    view.prepareTurn("ollama", { workspacePath: "X:\\Offline", useObsidianVault: false }, {}, ""),
    /workspace selected when sending is unavailable/,
  );
});

test("all languages can override the host without changing workspace permissions", async () => {
  const { api, local, plugin } = localizedPlugin("fr-CA");
  assert.deepEqual(Object.keys(api.UI_LANGUAGES), Object.keys(languageSamples));
  for (const [language, [title, write, setting]] of Object.entries(languageSamples)) {
    plugin.loadData = async () => ({ language, permissionMode: "workspace-ask" });
    await plugin.loadSettings();
    assert.equal(plugin.settings.language, language);
    assert.equal(api.resolveLanguage(language), language);
    assert.equal(local.tr("Interface language", "界面语言"), setting);
    assert.equal(local.conversationTitle({}), title);
    const mode = api.PERMISSION_MODES.find((p) => p.value === plugin.settings.permissionMode);
    assert.equal(local.permissionForUi(mode, "codex", {}).shortLabel, write);
    assert.equal(local.permissionForUi(mode, "ollama", {}).shortLabel, write);
    assert.equal(api.getToolsForPermissionMode("chat-only").length, 0);
    const readOnly = api.getAgentToolsForPermissionMode("read-only");
    assert(!readOnly.some((t) => t.function.name === "write_file"));
    assert(readOnly.some((t) => t.function.name === "ask_user_question"));
  }
  plugin.loadData = async () => ({ language: "auto" });
  await plugin.loadSettings();
  assert.equal(local.conversationTitle({}), languageSamples.fr[0]);
});

test("all literal tr calls have complete translations with the same numbered slots", () => {
  const { local } = localizedPlugin("en");
  const slots = (s) => (s.match(/\{\d+\}/g) || []).sort();
  const literal = /(?<!\w)tr\(\s*("(?:[^"\\]|\\.)*"),\s*("(?:[^"\\]|\\.)*")/g;
  const pairs = [...src.matchAll(literal)].map(([, en, zh]) => [JSON.parse(en), JSON.parse(zh)]);
  assert(pairs.length > 600);
  for (const [lang, table] of Object.entries(local.TRANSLATIONS)) {
    const source = new Set();
    for (const [en, zh] of pairs) {
      const key = lang === "zh-Hant" ? zh : en;
      source.add(key);
      assert(Object.hasOwn(table, key) && table[key].trim(), lang + " missing " + key);
      assert.deepEqual(slots(table[key]), slots(en), lang + " slots for " + en);
    }
    assert.deepEqual(Object.keys(table).sort(), [...source].sort(), lang + " unused entries");
  }
});

test("generated titles, failure markers and CLI guidance survive every language switch", () => {
  const locales = Object.keys(languageSamples).map((code) => localizedPlugin(code).local);
  for (const sender of locales) {
    const title = sender.tr("New chat {0}", "新对话 {0}", 27);
    const error = sender.tr("**Run failed**: {0}", "**执行失败**：{0}", "Test");
    const status = sender.tr("Antigravity status: {0}{1}{2}", "Antigravity 执行状态: {0}{1}{2}", "ERROR", "", "");
    const untitled = sender.tr("Untitled session ({0})", "未命名会话 ({0})", "04/01");
    const prompt = "Quoted $& {0} {1} 原文";
    const wire = sender.maybeAppendCliQuestionProtocol(prompt);
    assert.match(wire, /mais-question/);
    for (const reader of locales) {
      assert.equal(reader.conversationTitle({ title, messages: [] }), reader.conversationTitle({}) + " 27");
      assert.equal(reader.conversationTitle({ title, messages: [{}] }), title);
      assert(reader.RUN_FAILED.test(error));
      assert(reader.AGY_ERROR.test(status));
      assert(reader.UNTITLED_SESSION.test(untitled));
      assert.equal(reader.stripCliInjectedFooter(wire), prompt);
      assert.equal(reader.maybeAppendCliQuestionProtocol(wire), wire);
    }
  }
});

// 3.4 review and provenance regression cases. All paths are fictitious.
