"use strict";

const { focusMenuTarget } = require("./navigation.js");
const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { resolveActiveModelProfile } = require("../../core/models/profiles.js");
const { getVendorMeta } = require("../../core/models/vendors.js");
const { getVendorKey } = require("../../infrastructure/credentials.js");
const { Notice, requestUrl } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { clearPopContentKeepingOrbit } = require("../shared/orbit.js");
const { renderModelList } = require("./model-list.js");
const { renderModelSlider } = require("./model-slider.js");

const menusModelsMethods = {
  getActiveModelProfile(vendorId) {
    const vid = vendorId || this.plugin.settings.activeVendor;
    return resolveActiveModelProfile(vid, this.plugin.settings, this.codexModels, this.codexDefaults);
  },

  async syncVendorModelsFromApi(vendorId) {
    const vendorMeta = getVendorMeta(vendorId);
    const cfg = this.plugin.settings.vendors[vendorId] || {};
    const apiKey = getVendorKey(this.app, cfg);
    const baseUrl = (cfg.baseUrl || "").replace(/\/+$/, "");
    if (!apiKey && !vendorMeta.noKeyRequired) {
      new Notice(tr("Set the {0} API key in settings first", "请先在设置中填写 {0} 的 API Key", vendorMeta.shortLabel || vendorId));
      return false;
    }
    try {
      const isAnthropic = vendorId === "claude";
      const headers = isAnthropic
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : apiKey
          ? { Authorization: `Bearer ${apiKey}` }
          : {};
      const res = await requestUrl({
        url: `${baseUrl}/models`,
        method: "GET",
        headers,
        throw: false
      });
      let ids = [];
      if (res.status >= 200 && res.status < 300) {
        const data = res.json || JSON.parse(res.text || "{}");
        ids = Array.isArray(data.data)
          ? data.data.map((m) => m && (m.id || m.slug || m.name)).filter(Boolean)
          : [];
      } else if (vendorId === "ollama") {
        const tagsUrl = `${baseUrl.replace(/\/v1$/, "")}/api/tags`;
        const tagRes = await requestUrl({ url: tagsUrl, method: "GET", throw: false });
        if (tagRes.status >= 200 && tagRes.status < 300) {
          const tagData = tagRes.json || JSON.parse(tagRes.text || "{}");
          ids = Array.isArray(tagData.models)
            ? tagData.models.map((m) => m && (m.name || m.model)).filter(Boolean)
            : [];
        } else {
          new Notice(tr("Could not fetch local Ollama models (HTTP {0})", "拉取本机 Ollama 模型失败 (HTTP {0})", tagRes.status));
          return false;
        }
      } else {
        new Notice(tr("Could not fetch models (HTTP {0})", "拉取模型失败 (HTTP {0})", res.status));
        return false;
      }
      if (ids.length === 0) {
        new Notice(vendorId === "ollama" ? tr("No downloaded Ollama models found", "未在本机 Ollama 发现已下载模型") : tr("The provider returned no available models", "接口未返回可用模型列表"));
        return false;
      }
      this.plugin.settings.syncedModelsByVendor[vendorId] = ids;
      if (!await saveViewState(this.plugin)) return false;
      new Notice(tr("Synced {0} models from {1}", "已同步 {0} 个{1}模型", ids.length, vendorId === "ollama" ? tr("local Ollama", "本机 Ollama ") : tr("your account", "官方账号")));
      return true;
    } catch (err) {
      new Notice(tr("Could not fetch models: {0}", "拉取模型失败：{0}", err && err.message ? err.message : String(err)));
      return false;
    }
  },

  openModelControlPopover(anchorEl) {
    const vendorId = this.plugin.settings.activeVendor;
    const initProfile = this.getActiveModelProfile(vendorId);
    const useSliderStart = initProfile.reasoningMode === "slider" && initProfile.levels.length > 0;
    const composerAnchor = this.composerCardEl || anchorEl;

    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: composerAnchor,
        placement: "top",
        align: "left",
        gap: 6,
        matchAnchorWidth: true,
        maxMatchWidth: 320,
        maxHeight: 340,
        boundsEl: this.rootEl || this.contentEl,
        popoverClass: useSliderStart ? "is-slider-popover" : ""
      },
      (pop, reposition, outerPopArg) => {
        const outerPop = outerPopArg || pop._outerPopover || pop;
        let viewMode = useSliderStart ? "slider" : "models";

        const render = (next = viewMode) => {
          if (!outerPop.isConnected || outerPop.classList.contains("is-closing")) return;
          const focused = outerPop.ownerDocument.activeElement;
          const keepFocus = outerPop.contains(focused) && focused.matches(":focus-visible");
          const switchIndex = keepFocus ? Array.from(outerPop.querySelectorAll("[role=switch]")).indexOf(focused) : -1;
          const profile = this.getActiveModelProfile(vendorId);
          const showingSlider = next === "slider" && profile.reasoningMode === "slider" && profile.levels.length > 0;
          outerPop.classList.toggle("is-slider-popover", showingSlider);
          clearPopContentKeepingOrbit(pop);
          const direction = next === "models" ? "mais-stage-forward" : "mais-stage-back";
          const stage = this.createPopElement(pop, "div", "mais-stage-pane" + (next === viewMode ? "" : " " + direction));
          viewMode = next;
          const options = { stage, profile, vendorId, outerPop, render };
          if (showingSlider) renderModelSlider(this, options);
          else renderModelList(this, options, initProfile.reasoningMode === "slider");
          if (keepFocus) {
            const sameSwitch = switchIndex >= 0 ? outerPop.querySelectorAll("[role=switch]")[switchIndex] : null;
            const sameFast = focused.classList.contains("mais-fast-toggle") && outerPop.querySelector(".mais-fast-toggle");
            focusMenuTarget(sameSwitch || sameFast || outerPop.querySelector("[role=slider], .mais-pop-item.is-active")
              || outerPop.querySelector(".mais-pop-item"));
          }
          if (typeof reposition === "function") {
            reposition();
            outerPop.ownerDocument.defaultView.requestAnimationFrame(() => {
              if (outerPop.isConnected && !outerPop.classList.contains("is-closing")) reposition();
            });
          }
        };
        render();
      }
    );
  }
};

module.exports = { menusModelsMethods };
