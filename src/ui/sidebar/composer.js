"use strict";

const { retainContextPress } = require("./context-press.js");
const { dirtyDraft } = require("../../application/sessions/recovery.js");
const { feedbackIntent } = require("../../core/study/feedback.js");
const { openPanel } = require("../study/panel.js");
const { currentScope } = require("../../application/study/journal.js");
const { addPageMenuItem, renderPageOffer } = require("./web-context.js");
const { browserTicket, connectedTab } = require("../../application/web-link.js");
const { readNoteReference, referenceFile } = require("../../infrastructure/note-reference.js");
const { mayAutoAttach } = require("../../application/turn-options.js");
const { foregroundWebView } = require("../../infrastructure/web-viewer.js");
const { documentKind, documentLimit } = require("../../core/document.js");
const { selectedFile, bindAttachmentTools } = require("../../application/attachment-tools.js");
const { decodeText } = require("../../infrastructure/documents/text.js");
const { pageButton } = require("../modal/page.js");
const { sectionAttached } = require("../../core/sections.js");
const { imageAttachment, quoteAttachment } = require("./attachments.js");
const { composerReady, startFileBatch } = require("../../application/sessions/drafts.js");
const { openNotePicker } = require("./note-picker.js");
const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { tr } = require("../../i18n/index.js");
const { Notice, setIcon } = require("obsidian");
const { renderAttachmentImage, sourceButton } = require("../sources/reveal.js");
const { quoteDocument, sourceLabel } = require("../../core/sources.js");
const path = require("path");

const sidebarComposerMethods = {
  autoResizeTextarea() {
    const el = this.inputEl;
    if (!el) return;
    el.style.removeProperty("height");
    const nextH = Math.max(44, Math.min(el.scrollHeight, 160));
    el.style.height = `${nextH}px`;
    const hasContent = Boolean((el.value || "").trim()) || this.pendingAttachments.length > 0;
    for (const button of [this.sendBtnEl, this.steerBtnEl]) {
      if (!button || button.classList.contains("is-empty") === !hasContent) continue;
      button.classList.toggle("is-empty", !hasContent);
      button.setAttribute("aria-disabled", String(!hasContent));
    }
  },

  resetInputHistoryNav() {
    this._inputHistoryIndex = -1;
    this._inputHistoryDraft = "";
    this._inputHistoryConvId = "";
    this._inputHistoryBrowsing = false;
  },

  getCurrentConvInputHistory() {
    const conv = this.getCurrentConversation();
    if (!conv) return [];
    const list = [];
    for (const m of conv.messages || []) {
      if (!m || m.role !== "user") continue;
      const txt = String(m.content || "").trim();
      if (!txt) continue;
      if (list[list.length - 1] !== txt) list.push(txt);
    }
    const queue = typeof this.getQueueForConv === "function" ? this.getQueueForConv(conv.id) : [];
    for (const item of queue || []) {
      const txt = String((item && (item.rawPrompt || item.effectivePrompt)) || "").trim();
      if (!txt) continue;
      if (list[list.length - 1] !== txt) list.push(txt);
    }
    return list;
  },

  handleComposerHistoryKey(ev) {
    const ta = this.inputEl;
    if (!ta) return;
    if (ta.selectionStart !== ta.selectionEnd) return;

    const conv = this.getCurrentConversation();
    const convId = conv ? conv.id : "";
    if (this._inputHistoryConvId && this._inputHistoryConvId !== convId) {
      this.resetInputHistoryNav();
    }

    const history = this.getCurrentConvInputHistory();
    if (history.length === 0) return;

    const val = ta.value || "";
    const pos = ta.selectionStart || 0;

    if (ev.key === "ArrowUp") {
      const canStepUp =
        this._inputHistoryBrowsing ||
        val.length === 0 ||
        pos === 0 ||
        (this._inputHistoryIndex === -1 &&
          val.slice(0, pos).indexOf("\n") === -1 &&
          val.indexOf("\n") === -1 &&
          val.length <= 28);
      if (!canStepUp) return;

      ev.preventDefault();
      if (this._inputHistoryIndex === -1) {
        this._inputHistoryDraft = val;
        this._inputHistoryConvId = convId;
        this._inputHistoryIndex = history.length - 1;
      } else if (this._inputHistoryIndex > 0) {
        this._inputHistoryIndex -= 1;
      } else {
        this._inputHistoryIndex = 0;
        this._inputHistoryBrowsing = true;
        ta.setSelectionRange(val.length, val.length);
        return;
      }

      const nextVal = history[this._inputHistoryIndex];
      ta.value = nextVal;
      this._inputHistoryBrowsing = true;
      this.autoResizeTextarea();
      ta.setSelectionRange(nextVal.length, nextVal.length);
      return;
    }

    if (ev.key === "ArrowDown") {
      if (this._inputHistoryIndex === -1) return;
      const canStepDown = this._inputHistoryBrowsing || pos === val.length;
      if (!canStepDown) return;

      ev.preventDefault();
      if (this._inputHistoryIndex < history.length - 1) {
        this._inputHistoryIndex += 1;
        const nextVal = history[this._inputHistoryIndex];
        ta.value = nextVal;
        this._inputHistoryBrowsing = true;
        this.autoResizeTextarea();
        ta.setSelectionRange(nextVal.length, nextVal.length);
      } else {
        const draft = this._inputHistoryDraft || "";
        this.resetInputHistoryNav();
        ta.value = draft;
        this.autoResizeTextarea();
        ta.setSelectionRange(draft.length, draft.length);
      }
    }
  },

  readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error(tr("Could not read file", "读取文件失败")));
      reader.readAsDataURL(file);
    });
  },

  bindAttachmentTools,

  readFileAsText(file) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {resolve(decodeText(new Uint8Array(reader.result)).text);}
        catch (error) {reject(error);}
      };
      reader.onerror = () => reject(reader.error || new Error(tr("Could not read text", "读取文本失败")));
      reader.readAsArrayBuffer(file);
    });
  },

  async addAttachmentFiles(fileList) {
    const batch = startFileBatch(this);
    if (!batch) return;
    const doc = this.inputEl.ownerDocument;
    const focus = doc?.activeElement;
    let added = false;
    try {
      for (const file of Array.from(fileList || [])) {
        if (!batch.alive()) break;
        if (!file) continue;
        const name = file.name || tr("Pasted-image-{0}.png", "粘贴图片-{0}.png", Date.now());
        if (file.size > documentLimit) {
          new Notice(tr("File {0} exceeds the {1} MiB limit","文件 {0} 超过 {1} MiB 上限",name,documentLimit/1048576));
          continue;
        }
        try {
          // File bytes determine the format. Neither a user-controlled MIME
          // type nor an unknown extension is enough to declare a text file.
          let attachment;
          if (typeof file.arrayBuffer==="function") {
            const data=await file.arrayBuffer();
            if (!batch.alive()) break;
            attachment=await selectedFile(name,data,batch.alive);
          } else if (/\.(?:png|jpe?g|gif|webp)$/i.test(name)) {
            const image=imageAttachment(await this.readFileAsDataUrl(file),name,null);
            if (!batch.alive()) break;
            if (image) {batch.add(image);added=true;}
            continue;
          } else if (/\.(?:txt|md|csv|tsv|json|yaml|yml|toml|py|js|ts|tsx|jsx|tex|html|css)$/i.test(name)) {
            const text=await this.readFileAsText(file);
            if (!batch.alive()) break;
            attachment=await selectedFile(name,new TextEncoder().encode(text),batch.alive);
          } else throw Error();
          if (!batch.alive()) break;
          if (attachment.image) {
            const {mimeType,data}=attachment.image;
            const img=imageAttachment("data:"+mimeType+";base64,"+data,name,null);
            if (!img) continue;
            batch.add({...img,documentPage:!!attachment.documentPage});
          } else batch.add(attachment);
          added=true;
        } catch (_) {
          if (batch.alive()) new Notice(tr("Cannot read {0}. Check its format, encoding or password protection.",
            "无法读取 {0}，请检查文件格式、编码或加密状态。",name));
        }
      }
    } finally {
      if (batch.finish() && added) {
        this.renderContextRow();
        if (doc?.activeElement === focus || doc?.activeElement === doc?.body) this.inputEl?.focus();
      }
    }
  },

  addImageDataUrlAttachment(dataUrl, name = tr("Screenshot.png", "截图.png"), shouldFocus = true, source = null) {
    const image = imageAttachment(dataUrl, name, source);
    if (!image) return;
    this.pendingAttachments.push(image);
    this.renderContextRow();
    if (shouldFocus && this.inputEl) this.inputEl.focus();
  },

  addQuoteAttachment(data) {
    const quote = quoteAttachment(data);
    if (!quote) return;
    this.pendingAttachments.push(quote);
    this.renderContextRow();
    if (this.inputEl) this.inputEl.focus();
  },

  async askWithQuote({ text, sourcePath, lineInfo, source, prompt, web, truncated }) {
    // The question sent from the selection toolbar is self-contained. Never
    // replace the sidebar draft or silently include its other attachments.
    const quote = quoteAttachment({ text, sourcePath, lineInfo, source, web, truncated });
    const rawPrompt = prompt?.trim() || tr("Please explain the quoted passage.", "请解释或分析上述引用内容。");
    const conv = this.getCurrentConversation();
    if (this._closed || !conv) return;
    const payload = {
      convId: conv.id, vendorId: this.plugin.settings.activeVendor, rawPrompt,
      effectivePrompt: rawPrompt, attachments: quote ? [quote] : []
    };
    if (this.isConvBusy(conv.id)) this.enqueueCurrentDraft(payload);
    else await this.executeTurnPayload(payload);
  },

  openAttachMenu(anchorEl) {
    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.composerCardEl || anchorEl,
        placement: "top",
        align: "right",
        minWidth: 252,
        maxWidth: 288,
        maxHeight: 320,
        popoverClass: "mais-attach-panel",
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      addPageMenuItem(this, list);
      const activeFile = foregroundWebView(this) ? null : this.app.workspace.getActiveFile();
      const current = activeFile?.extension?.toLowerCase() === "md" ? activeFile : null;
      const paused = this.plugin.settings.permissionMode === "chat-only";
      const enabled = Boolean(this.plugin.settings.includeActiveNote);
      const hint = paused
        ? enabled ? tr("Paused in chat only · Click to turn off", "纯聊天已暂停，点击可关闭自动附带")
          : tr("Chat only allows manual quotes", "纯聊天仅支持手动引用")
        : current ? tr("Send path and up to 48,000 characters · {0}", "发送路径和最多 48,000 字 · {0}", current.name)
          : tr("No note open", "当前无打开的笔记");

      const automatic = this.createPopItem(list, {
        title: tr("Auto-attach current note", "自动附带当前笔记"),
        sub: hint,
        icon: "file-text",
        active: enabled && !paused,
        disabled: paused && !enabled,
        onClick: async () => {
          if (this.plugin.settings.permissionMode === "chat-only" && !this.plugin.settings.includeActiveNote) return;
          this.plugin.settings.includeActiveNote = !this.plugin.settings.includeActiveNote;
          this.closePopover();
          this.renderContextRow();
          await saveViewState(this.plugin);
        }
      });
      automatic.setAttribute("aria-pressed", String(enabled));

      this.createPopItem(list, {
        title: tr("Quote a vault note", "引用库内笔记"),
        sub: tr("Type @ to search notes", "输入 @ 搜索笔记"),
        icon: "files",
        onClick: () => openNotePicker(this)
      });

      this.createPopItem(list, {
        title: tr("Upload an image or file…", "上传图片或文件…"),
        sub: tr("Paste with Ctrl+V or drag and drop", "支持直接 Ctrl+V 粘贴或拖拽"),
        icon: "image-plus",
        onClick: () => {
          this.closePopover();
          if (this.fileInputEl) this.fileInputEl.click();
        }
      });

      this.createPopItem(list, {
        title: tr("Ask about a region", "框选区域截图询问"),
        sub: tr("Select a chart, equation, or part of a PDF", "拖动框选图表、公式或 PDF 区域"),
        icon: "crop",
        onClick: () => {
          this.closePopover();
          this.plugin.startRegionBoxSelect();
        }
      });
    });
  },

  updateActiveNoteChip() {
    this.renderContextRow();
  },

  renderContextRow() {
    dirtyDraft(this);
    if (!this.contextRowEl || !this.attachBtnEl) return;
    const enabled = this.plugin.settings.includeActiveNote && this.plugin.settings.permissionMode !== "chat-only";
    this.attachBtnEl.classList.toggle("is-active", enabled || this.pendingAttachments.length > 0);
    if (retainContextPress(this)) return;
    const previousCount = this.contextRowEl.childElementCount;
    const previousTop = this.contextRowEl.scrollTop;
    this.contextRowEl.empty();
    this.contextRowEl.removeClass("has-web-permission");

    const activeFile = foregroundWebView(this) ? null : this.app.workspace.getActiveFile();
    if (!this.pendingAttachments.length && this._webChoice?.needsTab && renderPageOffer(this)) {
      this.autoResizeTextarea();
      return;
    }
    if (activeFile || this.pendingAttachments.length) this._webChoice = null;
    const hasNote = enabled && activeFile?.extension === "md" && referenceFile(this.app.vault,activeFile) && mayAutoAttach(this,activeFile.path) &&
      !sectionAttached(this.pendingAttachments, activeFile.path);
    if (!this.inputEl?.value.trim()) this._starterDraft = null;
    if (!hasNote && this.pendingAttachments.length === 0) {
      if (renderPageOffer(this)) {
        this.autoResizeTextarea();
        return;
      }
      const suggested = this.suggestedNote();
      if (suggested) {
        this.renderStarterSuggestion(suggested);
        this.autoResizeTextarea();
        return;
      }
      this.contextRowEl.addClass("is-hidden");
      this.autoResizeTextarea();
      return;
    }

    this.contextRowEl.removeClass("is-hidden");

    if (this.pendingAttachments.length && connectedTab(this) && !this.pendingAttachments.some(a => a.web)) {
      renderPageOffer(this);
    }
    if (hasNote) {
      const chip = this.contextRowEl.createDiv({
        cls: "mais-note-chip",
        attr: { title: tr("Note attached: {0}", "随消息附带笔记：{0}", activeFile.path) }
      });
      const iconSpan = chip.createSpan({ cls: "mais-note-chip-icon" });
      setIcon(iconSpan, "file-text");
      chip.createSpan({ cls: "mais-note-chip-name", text: activeFile.name });
      const closeBtn = chip.createEl("button", {
        cls: "mais-note-chip-close",
        attr: { type: "button", title: tr("Turn off automatic note attachment", "关闭自动附带笔记"), "aria-label": tr("Turn off automatic note attachment", "关闭自动附带笔记") }
      });
      setIcon(closeBtn, "x");
      closeBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        this.plugin.settings.includeActiveNote = false;
        await saveViewState(this.plugin);
        this.renderContextRow();
      });
    }

    const sources = this.pendingAttachments.map(att => att.source).filter(Boolean);
    for (const att of this.pendingAttachments) {
      if (att.kind === "image") {
        const thumbWrap = this.contextRowEl.createDiv({
          cls: "mais-att-thumb",
          attr: { title: att.name }
        });
        renderAttachmentImage(this.app, thumbWrap, att);
        const rmBtn = thumbWrap.createEl("button", {
          cls: "mais-att-thumb-close",
          attr: { type: "button", title: tr("Remove image", "移除图片"), "aria-label": tr("Remove image", "移除图片") }
        });
        setIcon(rmBtn, "x");
        rmBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.pendingAttachments = this.pendingAttachments.filter((x) => x.id !== att.id);
          this.renderContextRow();
        });
      } else {
        const isQuote = att.kind === "quote";
        const source = quoteDocument(att, this.app.vault.configDir);
        const chip = this.contextRowEl.createDiv({
          cls: isQuote ? "mais-note-chip mais-quote-chip" : "mais-note-chip mais-att-chip",
          attr: { title: att.web ? att.web.host : source ? source.path : isQuote ? att.text : att.name }
        });
        const iconSpan = chip.createSpan({ cls: "mais-note-chip-icon" });
        setIcon(iconSpan, att.web ? "globe" : isQuote ? "quote" : documentKind(att.name) ? "file-text" : "file-code");
        const label = att.sectionTitle ? att.sectionTitle + " · " + sourceLabel(att.source, sources)
          : att.vaultNote ? sourceLabel(att.source, sources) : isQuote
          ? `${att.sourcePath ? `${att.source ? sourceLabel(att.source) : path.basename(att.sourcePath)}：` : ""}${att.text.replace(/\s+/g, " ").slice(0, 24)}`
          : att.name;
        if (att.web) pageButton(this.app, chip, att, "mais-note-chip-name");
        else if (source) sourceButton(this, chip, source, label, null, "mais-note-chip-name");
        else chip.createSpan({ cls: "mais-note-chip-name", text: label });
        if (att.documentExcerpt) {
          const limit = tr("Preview only. This turn can read further pages and search the attachment.","当前仅预览，本轮可继续读取后续页面或搜索附件。");
          chip.createSpan({cls:"mais-quote-limit",text:tr("Excerpt","节选"),attr:{title:limit,"aria-label":limit}});
        }
        if (att.truncated) {
          const limit = tr("First 6,000 characters", "仅引用前 6,000 个字符");
          chip.createSpan({
            cls: "mais-quote-limit", text: tr("First 6,000", "前 6,000 字"),
            attr: { title: limit, "aria-label": limit }
          });
        }
        const rmBtn = chip.createEl("button", {
          cls: "mais-note-chip-close",
          attr: { type: "button", title: tr("Remove attachment", "移除附件"), "aria-label": tr("Remove attachment", "移除附件") }
        });
        setIcon(rmBtn, "x");
        rmBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.pendingAttachments = this.pendingAttachments.filter((x) => x.id !== att.id);
          this.renderContextRow();
        });
      }
    }

    // Keep the newest attachment and its remove button in view.
    this.contextRowEl.scrollTop = this.contextRowEl.childElementCount > previousCount
      ? this.contextRowEl.scrollHeight : previousTop;
    this.autoResizeTextarea();
  },

  stageStarter(prompt, needsNote) {
    const conv = this.getCurrentConversation();
    if (!this.inputEl || !conv || this.isConvBusy(conv.id)) return;
    const current = this.inputEl.value;
    const previous = this._starterDraft;
    const base = previous?.conv === conv && previous.value === current ? previous.base : current;
    const value = base ? base + (base.endsWith("\n") ? "" : "\n") + prompt : prompt;
    this._starterDraft = { conv, base, value, needsNote };
    this.inputEl.value = value;
    this.resetInputHistoryNav();
    this.renderContextRow();
    this.autoResizeTextarea();
    this.inputEl.focus();
  },

  suggestedNote() {
    const draft = this._starterDraft;
    if (this._closed || !draft?.needsNote || foregroundWebView(this) || !this.inputEl?.value.trim() || this.pendingAttachments.length ||
        this.plugin.settings.includeActiveNote || this.plugin.settings.permissionMode === "chat-only" ||
        this.getCurrentConversation() !== draft.conv || this.isConvBusy(draft.conv.id)) return null;
    const file = this.app.workspace.getActiveFile();
    return file?.extension === "md" && referenceFile(this.app.vault,file) && mayAutoAttach(this,file.path) ? file : null;
  },

  async quoteSuggestedNote(file) {
    if (!file || file !== this.suggestedNote()) return;
    const draft = this._starterDraft;
    const sourcePath = file.path;
    const missing = tr("Source unavailable", "来源不可用");
    try {
      const text = await readNoteReference(this,file,()=>this._starterDraft===draft && this.suggestedNote()===file);
      if (this._starterDraft !== draft || file.path !== sourcePath || this.suggestedNote() !== file) return;
      if (!text?.trim()) return new Notice(missing);
      this.addQuoteAttachment({ text, sourcePath, source: { path: sourcePath }, vaultNote: true });
    } catch (_) {
      if (!this._closed && this._starterDraft === draft) new Notice(missing);
    }
  },

  renderStarterSuggestion(file) {
    const row = this.contextRowEl;
    row.removeClass("is-hidden");
    const label = tr("Quote {0}", "引用 {0}", file.name);
    const action = row.createEl("button", {
      cls: "mais-note-chip mais-starter-quote",
      attr: { type: "button", title: file.path, "aria-label": label }
    });
    setIcon(action.createSpan({ cls: "mais-note-chip-icon" }), "plus");
    action.createSpan({ cls: "mais-note-chip-name", text: label });
    row.createDiv({
      cls: "mais-starter-caption",
      text: tr("Up to 6,000 characters. Sent quotes stay in this chat.", "最多引用 6,000 字，发送后保存在会话里")
    });
    action.addEventListener("click", async () => {
      if (action.disabled) return;
      action.disabled = true;
      try { await this.quoteSuggestedNote(file); }
      finally { action.disabled = false; }
    });
  },

  async handleSend({ skipWebOffer = false } = {}) {
    if (!composerReady(this)) return;
    if (!this.pendingAttachments.length && feedbackIntent(this.inputEl?.value) && this.teleCtxGroupEl?.isConnected && currentScope(this)) {
      openPanel(this,"feedback");
      this.inputEl.value="";
      this.resetInputHistoryNav();
      this.autoResizeTextarea();
      this.renderContextRow();
      return;
    }
    this._webChoice = null;
    const conv = this.getCurrentConversation();
    if (conv && this.isConvBusy(conv.id)) {
      this.enqueueCurrentDraft(null, skipWebOffer);
      return;
    }
    const rawPrompt = (this.inputEl && this.inputEl.value ? this.inputEl.value : "").trim();
    const attachmentsToSend = this.pendingAttachments.slice();
    if (!rawPrompt && attachmentsToSend.length === 0) return;

    const effectivePrompt = rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");
    const vendorId = this.plugin.settings.activeVendor;

    this.inputEl.value = "";
    this.resetInputHistoryNav();
    this.pendingAttachments = [];
    this.renderContextRow();
    this.autoResizeTextarea();

    await this.executeTurnPayload({
      convId: conv.id,
      vendorId,
      webTicket: skipWebOffer ? undefined : browserTicket(this, rawPrompt, attachmentsToSend),
      rawPrompt,
      effectivePrompt,
      attachments: attachmentsToSend
    });
  }
};

module.exports = { sidebarComposerMethods };
