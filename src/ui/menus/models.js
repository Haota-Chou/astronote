"use strict";

const { focusMenuTarget } = require("./navigation.js");
const { savePreferences, saveViewState } = require("../../infrastructure/storage/settings.js");
const { resolveActiveModelProfile } = require("../../core/models/profiles.js");
const { EFFORT_META, getVendorMeta } = require("../../core/models/vendors.js");
const { getVendorKey } = require("../../infrastructure/credentials.js");
const { Notice, requestUrl, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { attachOrbitEdgeEffect, clearPopContentKeepingOrbit, isGeminiCrimsonActive } = require("../shared/orbit.js");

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
        let prevViewMode = null;

      const createStage = () => {
        clearPopContentKeepingOrbit(pop);
        const stageCls =
          prevViewMode && prevViewMode !== viewMode
            ? `mais-stage-pane ${viewMode === "models" ? "mais-stage-forward" : "mais-stage-back"}`
            : "mais-stage-pane";
        return this.createPopElement(pop, "div", stageCls);
      };

      const renderModelList = (showBackHeader) => {
        const stage = createStage();
        const profile = this.getActiveModelProfile(vendorId);
        const cfg = this.plugin.settings.vendors[vendorId];
        const vendorMeta = getVendorMeta(vendorId);
        const listSpeed =
          profile.reasoningMode === "slider"
            ? profile.effectiveEffort
            : profile.reasoningMode === "toggle"
              ? profile.thinkingEnabled
                ? "high"
                : "muted"
              : profile.reasoningMode === "fixed-on"
                ? "high"
                : "medium";
        const gemCrimson = isGeminiCrimsonActive(vendorId, profile.effectiveEffort);
        attachOrbitEdgeEffect(outerPop, profile.stateTone || "default", "card", {
          vendorId,
          speed: listSpeed,
          geminiCrimson: gemCrimson
        });

        if (showBackHeader) {
          const toolbar = this.createPopElement(stage, "div", "mais-pop-toolbar");
          const backBtn = this.createPopElement(toolbar, "button", "mais-pop-tool-btn");
          backBtn.type = "button";
          const backIcon = this.createPopElement(backBtn, "span");
          setIcon(backIcon, "chevron-left");
          this.createPopElement(backBtn, "span", "", tr("Back to slider", "返回滑块"));
          backBtn.addEventListener("click", () => {
            prevViewMode = viewMode;
            viewMode = "slider";
            renderContent();
          });
          this.createPopElement(toolbar, "span", "mais-pop-badge", vendorMeta.shortLabel || vendorId);
        } else if (profile.reasoningMode === "toggle" || profile.supportsFastMode) {
          if (profile.reasoningMode === "toggle") {
            const toggleRow = this.createPopElement(stage, "div", "mais-toggle-row");
            const left = this.createPopElement(toggleRow, "div", "mais-toggle-label-wrap");
            const tIcon = this.createPopElement(left, "span", "mais-pop-item-icon");
            setIcon(tIcon, "brain");
            const txtWrap = this.createPopElement(left, "div", "mais-pop-item-main");
            this.createPopElement(txtWrap, "span", "mais-pop-item-title", tr("Deep reasoning", "深度思考"));
            this.createPopElement(
              txtWrap,
              "span",
              "mais-pop-item-sub",
              profile.thinkingEnabled ? tr("Reasoning enabled", "已开启推理链路") : tr("Standard response", "标准快速响应")
            );

            const switchBtn = this.createPopElement(
              toggleRow,
              "button",
              `mais-switch-pill${profile.thinkingEnabled ? " is-on" : ""}`
            );
            switchBtn.type = "button";
            switchBtn.setAttribute("role", "switch");
            switchBtn.setAttribute("aria-label", tr("Deep reasoning", "深度思考"));
            switchBtn.setAttribute("aria-checked", String(profile.thinkingEnabled));
            this.createPopElement(switchBtn, "span", "mais-switch-knob");
            switchBtn.addEventListener("click", async () => {
              cfg.thinkingEnabled = !profile.thinkingEnabled;
              await saveViewState(this.plugin);
              this.updateControlsDisplay();
              prevViewMode = viewMode;
              renderContent();
            });
          }

          if (profile.supportsFastMode) {
            const fastRow = this.createPopElement(stage, "div", "mais-toggle-row");
            const left = this.createPopElement(fastRow, "div", "mais-toggle-label-wrap");
            const fIcon = this.createPopElement(left, "span", "mais-pop-item-icon");
            setIcon(fIcon, "zap");
            const txtWrap = this.createPopElement(left, "div", "mais-pop-item-main");
            this.createPopElement(txtWrap, "span", "mais-pop-item-title", tr("Fast mode", "快速模式"));
            this.createPopElement(txtWrap, "span", "mais-pop-item-sub", profile.fastDesc || tr("Faster output", "极速输出"));

            const switchBtn = this.createPopElement(
              fastRow,
              "button",
              `mais-switch-pill${profile.fastMode ? " is-on" : ""}`
            );
            switchBtn.type = "button";
            switchBtn.setAttribute("role", "switch");
            switchBtn.setAttribute("aria-label", tr("Fast mode", "快速模式"));
            switchBtn.setAttribute("aria-checked", String(profile.fastMode));
            this.createPopElement(switchBtn, "span", "mais-switch-knob");
            switchBtn.addEventListener("click", async () => {
              cfg.fastMode = !profile.fastMode;
              await saveViewState(this.plugin);
              this.updateControlsDisplay();
              prevViewMode = viewMode;
              renderContent();
            });
          }
          this.createPopElement(stage, "div", "mais-pop-divider");
        }

        const list = this.createPopElement(stage, "div", "mais-pop-list");
        for (const m of profile.catalog) {
          let badge = m.isCustom ? tr("Custom", "自定义") : m.isSynced ? tr("Synced", "同步") : "";
          if (!badge) {
            if (m.reasoningMode === "slider") badge = tr("Levels", "分级");
            else if (m.reasoningMode === "fixed-on") badge = tr("Reasoning", "推理");
            else if (m.reasoningMode === "toggle") badge = tr("Toggle", "开关");
          }
          this.createPopItem(list, {
            title: m.label,
            sub: m.desc || "",
            badge,
            active: profile.modelId === m.value,
            onClick: async () => {
              const choice = { model: m.value };
              if (m.reasoningMode === "slider" && Array.isArray(m.levels) && m.levels.length &&
                  cfg.reasoningEffort && !m.levels.includes(cfg.reasoningEffort)) {
                choice.reasoningEffort = "";
              }
              await savePreferences(this.plugin, cfg, choice);
              this.updateControlsDisplay();
              const nextProfile = this.getActiveModelProfile(vendorId);
              if (showBackHeader && nextProfile.reasoningMode === "slider") {
                prevViewMode = viewMode;
                viewMode = "slider";
                renderContent();
              } else {
                this.closePopover();
              }
            }
          });
        }

        this.createPopElement(list, "div", "mais-pop-divider");
        if (vendorId !== "codex") {
          this.createPopItem(list, {
            title: vendorId === "ollama" ? tr("Sync local Ollama models", "同步本机 Ollama 模型") : tr("Sync account models", "同步账号模型列表"),
            icon: "refresh-cw",
            onClick: async () => {
              const ok = await this.syncVendorModelsFromApi(vendorId);
              if (ok) {
                this.updateControlsDisplay();
                prevViewMode = viewMode;
                renderContent();
              }
            }
          });
        }
        this.createPopItem(list, {
          title: tr("Custom model ID…", "自定义模型 ID…"),
          icon: "plus",
          onClick: () => {
            this.closePopover();
            this.openCustomModelModal(vendorId);
          }
        });
      };

      const renderSliderCard = () => {
        const stage = createStage();
        const profile = this.getActiveModelProfile(vendorId);
        if (profile.reasoningMode !== "slider" || profile.levels.length === 0) {
          renderModelList(false);
          return;
        }
        const initTone = profile.effortMeta ? profile.effortMeta.tone : "default";
        const initIsPeak = profile.levels.length >= 2 && profile.effectiveEffort === profile.levels[profile.levels.length - 1];
        const initGemCrimson = isGeminiCrimsonActive(vendorId, profile.effectiveEffort);
        attachOrbitEdgeEffect(outerPop, initIsPeak ? "warp" : initTone, "card", {
          vendorId,
          speed: profile.effectiveEffort,
          geminiCrimson: initGemCrimson
        });

        const cfg = this.plugin.settings.vendors[vendorId];
        const levels = profile.levels;
        let currentIdx = Math.max(0, levels.indexOf(profile.effectiveEffort));

        const card = this.createPopElement(stage, "div", "mais-slider-card");
        card.setAttribute("data-vendor", vendorId);
        if (initGemCrimson) card.setAttribute("data-gemini-crimson", "true");
        const head = this.createPopElement(card, "div", "mais-slider-head");

        if (profile.supportsFastMode) {
          const fastBtn = this.createPopElement(
            head,
            "button",
            `mais-slider-icon-btn mais-fast-toggle${profile.fastMode ? " is-active" : ""}`
          );
          fastBtn.type = "button";
          fastBtn.title = profile.fastMode ? tr("Fast mode on ({0})", "快速模式已开启 ({0})", profile.fastDesc) : tr("Enable fast mode ({0})", "开启快速模式 ({0})", profile.fastDesc);
          fastBtn.setAttribute("aria-pressed", String(profile.fastMode));
          setIcon(fastBtn, "zap");
          fastBtn.addEventListener("click", async () => {
            cfg.fastMode = !profile.fastMode;
            await saveViewState(this.plugin);
            this.updateControlsDisplay();
            prevViewMode = viewMode;
            renderContent();
          });
        } else {
          this.createPopElement(head, "div", "mais-slider-spacer");
        }

        const center = this.createPopElement(head, "div", "mais-slider-center");
        const effortTitle = this.createPopElement(center, "div", "mais-slider-effort", profile.effortMeta.label);
        effortTitle.setAttribute("data-tone", profile.effortMeta.tone);

        const modelLink = this.createPopElement(center, "button", "mais-slider-model-link");
        modelLink.type = "button";
        this.createPopElement(modelLink, "span", "", profile.modelLabel);
        const linkChev = this.createPopElement(modelLink, "span", "mais-chevron");
        setIcon(linkChev, "chevron-right");
        modelLink.addEventListener("click", () => {
          prevViewMode = viewMode;
          viewMode = "models";
          renderContent();
        });

        const resetBtn = this.createPopElement(head, "button", "mais-slider-icon-btn mais-slider-reset");
        resetBtn.type = "button";
        resetBtn.title = tr("Restore provider defaults", "恢复当前厂家默认配置");
        setIcon(resetBtn, "rotate-ccw");
        resetBtn.addEventListener("click", async () => {
          const defaults = { model: "", reasoningEffort: "" };
          if ("fastMode" in cfg) defaults.fastMode = null;
          await savePreferences(this.plugin, cfg, defaults);
          this.updateControlsDisplay();
          prevViewMode = viewMode;
          renderContent();
        });

        const track = this.createPopElement(card, "div", "mais-slider-track");
        track.setAttribute("role", "slider");
        track.setAttribute("aria-label", tr("Deep reasoning", "深度思考"));
        track.tabIndex = 0;
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", String(Math.max(0, levels.length - 1)));

        const fill = this.createPopElement(track, "div", "mais-slider-fill");
        const warp = this.createPopElement(fill, "div", "mais-warp-stream");
        warp.setAttribute("aria-hidden", "true");
        this.createPopElement(warp, "span", "mais-warp-glow");
        this.createPopElement(warp, "span", "mais-warp-rim");

        const lanes = this.createPopElement(warp, "div", "mais-warp-lanes");
        const streakSpecs = [
          { y: "12%", r: "18px", len: "46px", h: "1.2px", dur: "0.62s", delay: "-0.12s", alpha: "0.78", tier: "is-mid" },
          { y: "19%", r: "34px", len: "68px", h: "1.8px", dur: "0.46s", delay: "-0.34s", alpha: "0.96", tier: "is-bright" },
          { y: "26%", r: "14px", len: "32px", h: "1.1px", dur: "0.76s", delay: "-0.58s", alpha: "0.58", tier: "is-soft" },
          { y: "31%", r: "52px", len: "74px", h: "1.5px", dur: "0.52s", delay: "-0.22s", alpha: "0.90", tier: "is-bright" },
          { y: "37%", r: "22px", len: "38px", h: "1.0px", dur: "0.84s", delay: "-0.45s", alpha: "0.50", tier: "is-soft" },
          { y: "42%", r: "12px", len: "58px", h: "2.0px", dur: "0.41s", delay: "-0.08s", alpha: "0.98", tier: "is-bright" },
          { y: "47%", r: "64px", len: "48px", h: "1.3px", dur: "0.68s", delay: "-0.39s", alpha: "0.74", tier: "is-mid" },
          { y: "52%", r: "26px", len: "76px", h: "1.6px", dur: "0.44s", delay: "-0.19s", alpha: "0.95", tier: "is-bright" },
          { y: "57%", r: "42px", len: "30px", h: "1.1px", dur: "0.88s", delay: "-0.71s", alpha: "0.52", tier: "is-soft" },
          { y: "62%", r: "16px", len: "56px", h: "1.7px", dur: "0.49s", delay: "-0.29s", alpha: "0.92", tier: "is-bright" },
          { y: "67%", r: "58px", len: "42px", h: "1.2px", dur: "0.66s", delay: "-0.51s", alpha: "0.70", tier: "is-mid" },
          { y: "72%", r: "20px", len: "64px", h: "1.4px", dur: "0.55s", delay: "-0.04s", alpha: "0.84", tier: "is-mid" },
          { y: "77%", r: "36px", len: "26px", h: "1.0px", dur: "0.92s", delay: "-0.63s", alpha: "0.46", tier: "is-soft" },
          { y: "83%", r: "15px", len: "52px", h: "1.6px", dur: "0.48s", delay: "-0.16s", alpha: "0.88", tier: "is-bright" },
          { y: "88%", r: "48px", len: "34px", h: "1.1px", dur: "0.74s", delay: "-0.42s", alpha: "0.60", tier: "is-soft" },
          { y: "23%", r: "84px", len: "54px", h: "1.3px", dur: "0.59s", delay: "-0.31s", alpha: "0.72", tier: "is-mid" },
          { y: "49%", r: "92px", len: "62px", h: "1.5px", dur: "0.51s", delay: "-0.67s", alpha: "0.82", tier: "is-mid" },
          { y: "70%", r: "78px", len: "44px", h: "1.2px", dur: "0.79s", delay: "-0.25s", alpha: "0.64", tier: "is-soft" }
        ];
        for (const sp of streakSpecs) {
          const streak = this.createPopElement(lanes, "span", `mais-warp-streak ${sp.tier}`);
          streak.style.setProperty("--w-y", sp.y);
          streak.style.setProperty("--w-r", sp.r);
          streak.style.setProperty("--w-len", sp.len);
          streak.style.setProperty("--w-h", sp.h);
          streak.style.setProperty("--w-dur", sp.dur);
          streak.style.setProperty("--w-delay", sp.delay);
          streak.style.setProperty("--w-alpha", sp.alpha);
        }

        const stopDots = levels.map((lvl, idx) => {
          const r = levels.length <= 1 ? 1 : idx / (levels.length - 1);
          const dot = this.createPopElement(track, "span", "mais-slider-stop");
          dot.style.left = `calc(14px + (100% - 28px) * ${r})`;
          return dot;
        });

        const thumb = this.createPopElement(track, "div", "mais-slider-thumb");

        const ticksRow = this.createPopElement(card, "div", "mais-slider-ticks");
        const tickBtns = levels.map((lvl, idx) => {
          const meta = EFFORT_META[lvl] || { shortTick: lvl };
          const tb = this.createPopElement(ticksRow, "button", "mais-slider-tick");
          tb.type = "button";
          tb.textContent = meta.shortTick || lvl;
          tb.addEventListener("click", async () => {
            await commitIdx(idx);
          });
          return tb;
        });

        const applyVisualIdx = (idx) => {
          const safeIdx = Math.max(0, Math.min(levels.length - 1, idx));
          const lvl = levels[safeIdx];
          const meta = EFFORT_META[lvl] || { label: lvl, tone: "medium" };
          const ratio = levels.length <= 1 ? 1 : safeIdx / (levels.length - 1);
          const isPeak = levels.length >= 2 && safeIdx === levels.length - 1;
          const warpLevel = isPeak ? "peak" : levels.length >= 4 && safeIdx === levels.length - 2 ? "warm" : "none";
          const gemCrimson = isGeminiCrimsonActive(vendorId, lvl);

          card.setAttribute("data-vendor", vendorId);
          card.setAttribute("data-warp", warpLevel);
          track.setAttribute("data-warp", warpLevel);
          fill.style.width = `calc(28px + (100% - 28px) * ${ratio})`;
          fill.setAttribute("data-tone", meta.tone);
          fill.setAttribute("data-warp", warpLevel);
          thumb.style.left = `calc(14px + (100% - 28px) * ${ratio})`;
          thumb.setAttribute("data-tone", meta.tone);
          thumb.setAttribute("data-warp", warpLevel);
          stopDots.forEach((d, i) => {
            d.classList.toggle("is-passed", i < safeIdx);
            d.classList.toggle("is-current", i === safeIdx);
          });
          effortTitle.textContent = meta.label;
          effortTitle.setAttribute("data-tone", meta.tone);
          effortTitle.setAttribute("data-warp", warpLevel);
          if (gemCrimson) {
            card.setAttribute("data-gemini-crimson", "true");
          } else {
            card.removeAttribute("data-gemini-crimson");
          }
          attachOrbitEdgeEffect(outerPop, isPeak ? "warp" : meta.tone, "card", {
            vendorId,
            speed: lvl,
            geminiCrimson: gemCrimson
          });
          track.setAttribute("aria-valuenow", String(safeIdx));
          track.setAttribute("aria-valuetext", meta.label);
          tickBtns.forEach((b, i) => {
            b.classList.toggle("is-active", i === safeIdx);
            b.setAttribute("aria-pressed", String(i === safeIdx));
          });
          currentIdx = safeIdx;
        };

        const commitIdx = async (idx) => {
          applyVisualIdx(idx);
          await savePreferences(this.plugin, cfg, { reasoningEffort: levels[currentIdx] });
          this.updateControlsDisplay();
        };

        const idxFromPointer = (clientX) => {
          const rect = track.getBoundingClientRect();
          const usable = Math.max(1, rect.width - 28);
          const ratio = Math.max(0, Math.min(1, (clientX - rect.left - 14) / usable));
          return Math.round(ratio * Math.max(0, levels.length - 1));
        };

        let dragging = false;
        track.addEventListener("pointerdown", (ev) => {
          dragging = true;
          if (track.setPointerCapture) {
            try {
              track.setPointerCapture(ev.pointerId);
            } catch (_) { /* A released pointer cannot be captured. */ }
          }
          applyVisualIdx(idxFromPointer(ev.clientX));
        });
        track.addEventListener("pointermove", (ev) => {
          if (!dragging) return;
          applyVisualIdx(idxFromPointer(ev.clientX));
        });
        const endDrag = async (ev) => {
          if (!dragging) return;
          dragging = false;
          await commitIdx(idxFromPointer(ev.clientX));
        };
        track.addEventListener("pointerup", endDrag);
        track.addEventListener("pointercancel", () => {
          dragging = false;
        });
        track.addEventListener("keydown", async (ev) => {
          if (ev.isComposing || ev.keyCode === 229 || ev.altKey || ev.metaKey || ev.ctrlKey) return;
          if (ev.key === "Home" || ev.key === "End") {
            ev.preventDefault();
            await commitIdx(ev.key === "Home" ? 0 : levels.length - 1);
          } else if (ev.key === "ArrowRight" || ev.key === "ArrowUp") {
            ev.preventDefault();
            await commitIdx(currentIdx + 1);
          } else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") {
            ev.preventDefault();
            await commitIdx(currentIdx - 1);
          }
        });

        applyVisualIdx(currentIdx);
      };

      const renderContent = () => {
        if (!outerPop.isConnected || outerPop.classList.contains("is-closing")) return;
        const focused = outerPop.ownerDocument.activeElement;
        const keepFocus = outerPop.contains(focused) && focused.matches(":focus-visible");
        const switchIndex = Array.from(outerPop.querySelectorAll("[role=switch]")).indexOf(focused);
        const curProfile = this.getActiveModelProfile(vendorId);
        const showingSlider = viewMode === "slider" && curProfile.reasoningMode === "slider" && curProfile.levels.length > 0;
        outerPop.classList.toggle("is-slider-popover", showingSlider);
        if (showingSlider) renderSliderCard();
        else renderModelList(initProfile.reasoningMode === "slider");
        if (keepFocus) {
          const sameSwitch = switchIndex >= 0 ? outerPop.querySelectorAll("[role=switch]")[switchIndex] : null;
          const sameFast = focused.classList.contains("mais-fast-toggle") && outerPop.querySelector(".mais-fast-toggle");
          focusMenuTarget(sameSwitch || sameFast || outerPop.querySelector("[role=slider], .mais-pop-item.is-active")
            || outerPop.querySelector(".mais-pop-item"));
        }
        prevViewMode = viewMode;
        if (typeof reposition === "function") {
          reposition();
          window.requestAnimationFrame(() => reposition());
        }
      };

      renderContent();
    });
  }
};

module.exports = { menusModelsMethods };
