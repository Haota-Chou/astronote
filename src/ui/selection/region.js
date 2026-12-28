"use strict";

const { captureWebRegion } = require("../../infrastructure/web-region.js");
const { tr } = require("../../i18n/index.js");
const { regionSource } = require("../sources/selection.js");
const { cropPdfPage } = require("../sources/reveal.js");
const { sourceLabel } = require("../../core/sources.js");
const { Notice } = require("obsidian");

const selectionRegionMethods = {
  async captureScreenRegionDataUrl(rect) {
    try {
      let webContents = null;
      try {
        const electron = require("electron");
        const remote = electron && electron.remote;
        if (remote && typeof remote.getCurrentWebContents === "function") {
          webContents = remote.getCurrentWebContents();
        }
      } catch (_) { /* Try the alternate capture bridge below. */ }
      if (!webContents && typeof window !== "undefined" && window.electron && window.electron.remote) {
        if (typeof window.electron.remote.getCurrentWebContents === "function") {
          webContents = window.electron.remote.getCurrentWebContents();
        }
      }
      if (!webContents || typeof webContents.capturePage !== "function") return "";
      const img = await webContents.capturePage({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height))
      });
      return img && typeof img.toDataURL === "function" ? img.toDataURL() : "";
    } catch (_) {
      return "";
    }
  },

  extractTextInsideRect(rect) {
    const root = activeDocument.querySelector(".workspace-split.mod-root");
    if (!root) return "";
    const walker = activeDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const hits = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      try {
        const r = activeDocument.createRange();
        r.selectNodeContents(node);
        const nr = r.getBoundingClientRect();
        const intersects =
          nr.width > 0 &&
          nr.height > 0 &&
          nr.right >= rect.left &&
          nr.left <= rect.right &&
          nr.bottom >= rect.top &&
          nr.top <= rect.bottom;
        if (intersects) hits.push(node.nodeValue.trim());
      } catch (_) { /* The text node can detach while measuring its range. */ }
    }
    return hits.join(" ").replace(/\s+/g, " ").trim();
  },

  startRegionBoxSelect() {
    this.hideSelectionUi({ immediate: true });
    if (this.boxOverlayCleanup) {
      try {
        this.boxOverlayCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this.boxOverlayCleanup = null;
    } else if (this.boxOverlayEl) {
      this.boxOverlayEl.remove();
      this.boxOverlayEl = null;
    }

    const hostDoc = activeDocument;
    const overlay = hostDoc.createElement("div");
    overlay.className = "mais-box-overlay";

    const tip = hostDoc.createElement("div");
    tip.className = "mais-box-tip";
    tip.textContent = tr("Drag to select an image, equation, PDF, or note · Esc to cancel", "拖动框选任意区域（图片 / 公式 / PDF / 笔记）· Esc 取消");

    const box = hostDoc.createElement("div");
    box.className = "mais-box-rect";
    box.addClass("is-hidden");

    const sizeBadge = hostDoc.createElement("div");
    sizeBadge.className = "mais-box-size";
    box.appendChild(sizeBadge);

    overlay.append(tip, box);
    hostDoc.body.appendChild(overlay);
    this.boxOverlayEl = overlay;

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const cleanup = () => {
      hostDoc.removeEventListener("keydown", onKeyDown);
      if (this.boxOverlayCleanup === cleanup) {
        this.boxOverlayCleanup = null;
      }
      if (this.boxOverlayEl) {
        this.boxOverlayEl.remove();
        this.boxOverlayEl = null;
      }
    };
    this.boxOverlayCleanup = cleanup;

    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        cleanup();
      }
    };
    hostDoc.addEventListener("keydown", onKeyDown);

    overlay.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      box.removeClass("is-hidden");
      box.style.left = `${startX}px`;
      box.style.top = `${startY}px`;
      box.style.removeProperty("width");
      box.style.removeProperty("height");
      if (overlay.setPointerCapture) {
        try {
          overlay.setPointerCapture(ev.pointerId);
        } catch (_) { /* A released pointer cannot be captured. */ }
      }
    });

    overlay.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const left = Math.min(startX, ev.clientX);
      const top = Math.min(startY, ev.clientY);
      const width = Math.abs(ev.clientX - startX);
      const height = Math.abs(ev.clientY - startY);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      sizeBadge.textContent = `${Math.round(width)} × ${Math.round(height)}`;
    });

    overlay.addEventListener("pointerup", async (ev) => {
      if (!dragging) return;
      dragging = false;
      const rect = {
        left: Math.min(startX, ev.clientX),
        top: Math.min(startY, ev.clientY),
        right: Math.max(startX, ev.clientX),
        bottom: Math.max(startY, ev.clientY),
        width: Math.abs(ev.clientX - startX),
        height: Math.abs(ev.clientY - startY)
      };
      cleanup();

      if (rect.width < 16 || rect.height < 16) return;

      const vendor = this.settings.activeVendor;
      const chat = this.settings.activeConversationByVendor[vendor];
      const web = captureWebRegion(this.app, hostDoc, rect);
      const sameChat = () => vendor === this.settings.activeVendor && chat === this.settings.activeConversationByVendor[vendor];
      const shot = web && await web;
      if (this._unloading || (web && !sameChat())) return;
      if (shot?.error) {
        new Notice(shot.error === "changed"
          ? tr("The page changed or is loading. Check the active tab and try again.", "页面已切换或正在加载。请确认当前标签页后重试。")
          : tr("No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.", "未从框选区域检测到文本或截图接口不可用，可尝试划词或 Ctrl+V 粘贴截图"));
        return;
      }
      if (!shot) await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const node = hostDoc.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
      const source = shot ? null : regionSource(this.app, node, rect);
      const dataUrl = shot?.result || (source?.page && cropPdfPage(node, rect)) || await this.captureScreenRegionDataUrl(rect);
      const extracted = dataUrl ? "" : this.extractTextInsideRect(rect);
      const view = await this.activateView();
      if (!view || (web && chat && !sameChat())) return;
      if (dataUrl) {
        const name = tr("Capture-{0}x{1}.png", "框选区域-{0}x{1}.png", Math.round(rect.width), Math.round(rect.height));
        view.addImageDataUrlAttachment(dataUrl, source?.page ? sourceLabel(source) + " · " + name : name, true, source);
        new Notice(tr("Screenshot added to the chat input", "已截取框选区域到对话输入框"));
        return;
      }

      if (extracted) {
        view.addQuoteAttachment({ text: extracted, source, sourcePath: source?.path || "" });
        new Notice(tr("Selected text added to the chat input", "已提取框选区域文本到对话输入框"));
      } else {
        new Notice(tr("No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.", "未从框选区域检测到文本或截图接口不可用，可尝试划词或 Ctrl+V 粘贴截图"));
      }
    });
  }
};

module.exports = { selectionRegionMethods };
