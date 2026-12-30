"use strict";

const { savePreferences, saveViewState } = require("../../infrastructure/storage/settings.js");
const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { attachOrbitEdgeEffect, isGeminiCrimsonActive } = require("../shared/orbit.js");
const { EFFORT_META } = require("../../core/models/vendors.js");

function buildStream(view, fill) {
  const warp = view.createPopElement(fill, "div", "mais-warp-stream");
  warp.setAttribute("aria-hidden", "true");
  view.createPopElement(warp, "span", "mais-warp-glow");
  view.createPopElement(warp, "span", "mais-warp-rim");

  const lanes = view.createPopElement(warp, "div", "mais-warp-lanes");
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
    const streak = view.createPopElement(lanes, "span", `mais-warp-streak ${sp.tier}`);
    streak.style.setProperty("--w-y", sp.y);
    streak.style.setProperty("--w-r", sp.r);
    streak.style.setProperty("--w-len", sp.len);
    streak.style.setProperty("--w-h", sp.h);
    streak.style.setProperty("--w-dur", sp.dur);
    streak.style.setProperty("--w-delay", sp.delay);
    streak.style.setProperty("--w-alpha", sp.alpha);
  }
}

function renderModelSlider(view, { stage, profile, vendorId, outerPop, render }) {
  const cfg = view.plugin.settings.vendors[vendorId];
  const levels = profile.levels;
  let selectedIdx = Math.max(0, levels.indexOf(profile.effectiveEffort));
  let currentIdx = -1;

  const card = view.createPopElement(stage, "div", "mais-slider-card");
  const head = view.createPopElement(card, "div", "mais-slider-head");

  if (profile.supportsFastMode) {
    const fastBtn = view.createPopElement(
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
      await saveViewState(view.plugin);
      view.updateControlsDisplay();
      render();
    });
  } else {
    view.createPopElement(head, "div", "mais-slider-spacer");
  }

  const center = view.createPopElement(head, "div", "mais-slider-center");
  const effortTitle = view.createPopElement(center, "div", "mais-slider-effort", profile.effortMeta.label);
  effortTitle.setAttribute("data-tone", profile.effortMeta.tone);

  const modelLink = view.createPopElement(center, "button", "mais-slider-model-link");
  modelLink.type = "button";
  view.createPopElement(modelLink, "span", "", profile.modelLabel);
  const linkChev = view.createPopElement(modelLink, "span", "mais-chevron");
  setIcon(linkChev, "chevron-right");
  modelLink.addEventListener("click", () => {
    render("models");
  });

  const resetBtn = view.createPopElement(head, "button", "mais-slider-icon-btn mais-slider-reset");
  resetBtn.type = "button";
  resetBtn.title = tr("Restore provider defaults", "恢复当前厂家默认配置");
  setIcon(resetBtn, "rotate-ccw");
  resetBtn.addEventListener("click", async () => {
    const defaults = { model: "", reasoningEffort: "" };
    if ("fastMode" in cfg) defaults.fastMode = null;
    await savePreferences(view.plugin, cfg, defaults);
    view.updateControlsDisplay();
    render();
  });

  const track = view.createPopElement(card, "div", "mais-slider-track");
  track.setAttribute("role", "slider");
  track.setAttribute("aria-label", tr("Deep reasoning", "深度思考"));
  track.tabIndex = 0;
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", String(Math.max(0, levels.length - 1)));

  const fill = view.createPopElement(track, "div", "mais-slider-fill");
  buildStream(view, fill);

  const stopDots = levels.map((lvl, idx) => {
    const r = levels.length <= 1 ? 1 : idx / (levels.length - 1);
    const dot = view.createPopElement(track, "span", "mais-slider-stop");
    dot.style.left = `calc(14px + (100% - 28px) * ${r})`;
    return dot;
  });

  const thumb = view.createPopElement(track, "div", "mais-slider-thumb");

  const ticksRow = view.createPopElement(card, "div", "mais-slider-ticks");
  const tickBtns = levels.map((lvl, idx) => {
    const meta = EFFORT_META[lvl] || { shortTick: lvl };
    const tb = view.createPopElement(ticksRow, "button", "mais-slider-tick");
    tb.type = "button";
    tb.textContent = meta.shortTick || lvl;
    tb.addEventListener("click", async () => {
      await commitIdx(idx);
    });
    return tb;
  });

  const applyVisualIdx = (idx) => {
    const safeIdx = Math.max(0, Math.min(levels.length - 1, idx));
    // Pointer events inside one tick leave the orbit and its animation alone.
    if (safeIdx === currentIdx) return;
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
    selectedIdx = currentIdx;
    await savePreferences(view.plugin, cfg, { reasoningEffort: levels[currentIdx] });
    view.updateControlsDisplay();
  };

  const idxFromPointer = (clientX) => {
    const rect = track.getBoundingClientRect();
    const usable = Math.max(1, rect.width - 28);
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left - 14) / usable));
    return Math.round(ratio * Math.max(0, levels.length - 1));
  };

  let pointer = null;
  track.addEventListener("pointerdown", (ev) => {
    if (pointer !== null || ev.button !== 0) return;
    pointer = ev.pointerId;
    try { track.setPointerCapture?.(pointer); } catch (_) { /* The pointer may already be released. */ }
    applyVisualIdx(idxFromPointer(ev.clientX));
  });
  track.addEventListener("pointermove", (ev) => {
    if (pointer === ev.pointerId) applyVisualIdx(idxFromPointer(ev.clientX));
  });
  track.addEventListener("pointerup", async (ev) => {
    if (pointer !== ev.pointerId) return;
    pointer = null;
    await commitIdx(idxFromPointer(ev.clientX));
  });
  const cancelDrag = (ev) => {
    if (pointer !== ev.pointerId) return;
    pointer = null;
    applyVisualIdx(selectedIdx);
  };
  track.addEventListener("pointercancel", cancelDrag);
  track.addEventListener("lostpointercapture", cancelDrag);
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

  applyVisualIdx(selectedIdx);
}

module.exports = { renderModelSlider };
