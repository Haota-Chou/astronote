"use strict";

const { mediaExecutablePath } = require("../infrastructure/media-local-process.js");
const { Setting,SecretComponent,Notice } = require("obsidian");
const { tr } = require("../i18n/index.js");
const { VENDORS } = require("../core/models/vendors.js");
const { asrEndpoint,mediaSettings } = require("../core/media-policy.js");
const { resetWebAccess } = require("../application/web-link.js");
const { VIEW_TYPE_MULTI_AI } = require("../constants.js");
const { saveViewState } = require("../infrastructure/storage/settings.js");

function mediaRow(plugin,setting) {
  const host=setting.settingEl;
  let panel,opening,trigger;
  setting.setDesc(tr("Player capture works out of the box. Configure optional tools or speech transcription.",
    "内置播放器可直接截帧。按需配置加速工具和语音转写。"));
  const label=tr("Configure media","媒体设置");
  const update=()=>{
    trigger.setButtonText(panel ? tr("Cancel","取消") : label);
    trigger.buttonEl.setAttribute("aria-expanded",String(!!panel));
  };
  const close=()=>{
    panel?.remove();
    panel=null;
    host.removeClass("mais-media-expanded");
    update();
  };
  setting.addButton(btn=>{
    trigger=btn;
    update();
    btn.onClick(()=>{
      if (opening) return;
      if (panel) return close();
      const {settings,app}=plugin;
      const draft=mediaSettings(settings.media);
      host.addClass("mais-media-expanded");
      panel=host.createDiv({cls:"mais-media-fields"});
      update();
      const row=title=>new Setting(panel).setName(title);
      const field=(name,key,placeholder)=>{
        let input;
        row(name).setClass("mais-media-text").addText(t=>{
          input=t.inputEl;
          input.setAttribute("aria-label",name);
          t.setPlaceholder(placeholder).setValue(draft[key] || "").onChange(value=>{draft[key]=value.trim();});
        });
        return input;
      };
      const title=text=>panel.createEl("h4",{text});
      const help=text=>panel.createDiv({cls:"setting-item-description",text});
      title(tr("Local acceleration","本机加速"));
      help(tr("Leave paths empty to search PATH. Commands require confirmation.","留空自动查找 PATH 中的程序。执行命令前会确认。"));
      const entries=[];
      for (const [name,key] of [["yt-dlp","ytDlp"],["ffmpeg","ffmpeg"],["ffprobe","ffprobe"]])
        entries.push([key,field(name,key,"PATH")]);
      title(tr("Transcribe audio","转写音频"));
      help(tr("Used only when the selected model cannot accept audio. Leave empty to keep transcription off.",
        "仅在模型不支持音频时使用。地址留空即关闭转写。"));
      const endpoint=field(tr("Transcription URL","转写服务地址"),"asrBase","http://127.0.0.1:8080/v1");
      const model=field(tr("Transcription model","转写模型"),"asrModel","whisper-1");
      if (app.secretStorage && typeof SecretComponent==="function") {
        const target=row(tr("Saved secret (optional)","已保存的密钥（可选）"));
        if (typeof target.addComponent==="function") target.addComponent(el=>{
          const sc=new SecretComponent(app,el).setValue(draft.apiKeySecret).onChange(name=>{
            draft.apiKeySecret=name || "";
            draft.asrTarget=asrEndpoint(draft.asrBase) || "";
          });
          endpoint.addEventListener("input",()=>{
            if (draft.apiKeySecret && asrEndpoint(endpoint.value.trim())!==draft.asrTarget) {
              draft.apiKeySecret=draft.asrTarget="";
              sc.setValue("");
            }
          });
          return sc;
        });
      }
      title(tr("Compatible audio API","兼容音频接口"));
      help(tr("Only enable this for compatible endpoints that accept input_audio. Native support is detected automatically.",
        "仅为支持 input_audio 的兼容服务开启。原生通道自动识别。"));
      const providers=VENDORS.filter(v=>!["codex","claude"].includes(v.id) && settings.vendors[v.id]);
      const enabled=new Map(providers.map(v=>[v.id,settings.vendors[v.id].supportsAudio===true]));
      const configured=new Map(providers.map(v=>[v.id,settings.vendors[v.id].baseUrl]));
      let key=enabled.has(settings.activeVendor) ? settings.activeVendor : providers[0]?.id,toggle;
      row("input_audio").addDropdown(d=>{
        d.selectEl.setAttribute("aria-label",tr("Compatible audio API","兼容音频接口"));
        for(const v of providers) d.addOption(v.id,v.shortLabel);
        d.setValue(key).onChange(id=>{key=id;toggle.setValue(enabled.get(id));});
      }).addToggle(t=>{
        toggle=t;
        t.toggleEl.setAttribute("aria-label","input_audio");
        t.setValue(enabled.get(key)).onChange(on=>enabled.set(key,on===true));
      });
      const error=panel.createDiv({cls:"mais-media-error",attr:{role:"alert"}});
      let invalidInput;
      const clear=()=>{
        invalidInput?.removeAttribute("aria-invalid");
        invalidInput=null;
        error.setText("");
      };
      panel.addEventListener("input",ev=>{ if (ev.target===invalidInput) clear(); });
      const invalid=(input,text)=>{
        clear();
        invalidInput=input;
        input.setAttribute("aria-invalid","true");
        input.closest(".setting-item")?.after(error);
        error.setText(text);
        input.focus({preventScroll:true});
        input.closest(".setting-item")?.scrollIntoView({block:"center",behavior:"instant"});
      };
      row("").addButton(save=>save.setButtonText(tr("Save","保存")).setCta().onClick(async()=>{
        if (opening || !panel.isConnected) return;
        for(const [name,input] of entries) if (draft[name] && (!mediaExecutablePath(name,draft[name]) || draft[name].length>1024))
          return invalid(input,tr("Choose an absolute path to the executable.","请填写程序的绝对路径。")+"  ·  "+input.getAttribute("aria-label"));
        const next=mediaSettings(draft);
        if (draft.asrBase && !next.asrBase || draft.apiKeySecret && !next.apiKeySecret)
          return invalid(endpoint,tr("Use HTTPS or a loopback address without credentials or query parameters.","请使用 HTTPS 或本机回环地址，地址中不能含密钥或查询参数。"));
        if (!next.asrModel) return invalid(model,tr("Check the model name.","请检查模型名称。"));
        const previous=settings.media;
        const changed=providers.map(v=>v.id).filter(id=>configured.get(id)===settings.vendors[id].baseUrl &&
          enabled.get(id)!==(settings.vendors[id].supportsAudio===true));
        if (!changed.length && JSON.stringify(previous)===JSON.stringify(next)) return close();
        opening=true;
        save.setDisabled(true);
        try {
          for(const leaf of app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)) resetWebAccess(leaf.view);
          settings.media=next;
          for(const id of changed) settings.vendors[id].supportsAudio=enabled.get(id);
          if (await saveViewState(plugin)) return close();
          settings.media=previous;
          // A failed readback must not retain an unverified enablement.
          for(const id of changed) settings.vendors[id].supportsAudio=false;
          await saveViewState(plugin);
          new Notice(tr("Media settings could not be verified. Reopen settings to check.","无法核实媒体设置是否保存。请重新打开设置检查。"));
        } finally {opening=false;save.setDisabled(false);}
      }));
      panel.querySelector("h4")?.scrollIntoView({block:"nearest",behavior:"instant"});
    });
  });
}

module.exports={mediaRow};
