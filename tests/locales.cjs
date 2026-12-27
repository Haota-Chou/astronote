"use strict";
const { vm, src, mockObs, mocks, ctx } = require("./fixture.cjs");

function localizedPlugin(hostLanguage) {
  const runtime = vm.createContext({
    ...ctx,
    module: { exports: {} },
    require: (name) =>
      name === "obsidian" ? { ...mockObs, getLanguage: () => hostLanguage } : mocks[name],
  });
  vm.runInContext(src, runtime, { timeout: 1500, filename: "main.js" });
  const PluginClass = runtime.module.exports;
  const plugin = new PluginClass();
  return {
    plugin,
    api: PluginClass._internals,
    local: PluginClass._internals,
  };
}

const languageSamples = {
  en: ["New chat", "Ask per turn", "Ask to write", "Interface language"],
  zh: ["新对话", "本轮确认", "写前确认", "界面语言"],
  "zh-Hant": ["新對話", "每輪確認", "寫前確認", "介面語言"],
  ja: ["新しいチャット", "ターンごとに確認", "書き込み確認", "表示言語"],
  ko: ["새 채팅", "매 턴 확인", "쓰기 확인", "인터페이스 언어"],
  es: ["Nuevo chat", "Por turno", "Confirmar escritura", "Idioma de la interfaz"],
  fr: ["Nouvelle discussion", "Par tour", "Confirmer l’écriture", "Langue de l’interface"],
  de: ["Neuer Chat", "Pro Runde", "Schreiben bestätigen", "Sprache der Oberfläche"],
};


module.exports = { localizedPlugin, languageSamples };
