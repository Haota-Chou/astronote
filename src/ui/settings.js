"use strict";

const { mediaRow } = require("./media-settings.js");
const { saveViewState } = require("../infrastructure/storage/settings.js");
const { studyName, studyDescription, changeStudyMode } = require("../application/study/options.js");
const { accessName, accessScope, changeWebAccess } = require("../application/web-access.js");
const { Notice, PluginSettingTab, SecretComponent, Setting } = require("obsidian");
const { UI_LANGUAGES, getCurrentLanguage, resolveLanguage, tr } = require("../i18n/index.js");
const { getVendorKey } = require("../infrastructure/credentials.js");

// Only the publisher can configure a sponsorship link, via the release manifest.
function sponsorshipPage(value) {
  if (typeof value !== "string") return null;
  try {
    const page = new URL(value);
    return page.protocol === "https:" && !page.username && !page.password ? page : null;
  } catch {
    return null;
  }
}

class MultiAISettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    if (typeof super.getSettingDefinitions === "function") return super.display();
    // Older hosts use imperative settings. Both paths share controls and storage.
    this.containerEl.empty();
    for (const group of this.getSettingDefinitions()) {
      new Setting(this.containerEl).setName(group.heading).setHeading();
      for (const item of group.items) {
        item.render(new Setting(this.containerEl).setName(item.name));
      }
    }
  }

  getSettingDefinitions() {
    const groups = [];
    const group = heading => groups.push({ type: "group", heading, items: [] });
    const add = (name, render) => {
      const current = groups.at(-1);
      current.items.push({ name, aliases: [current.heading], render });
    };
    group(tr("Astronote settings", "Astronote 设置"));

    add(tr("Interface language", "界面语言"), setting => {
      setting
        .setDesc(tr(
          "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.",
          "修改后请等待当前任务结束，再重新启用 Astronote 或重启 Obsidian。"
        ))
        .addDropdown((d) => {
          d.addOption("auto", tr("Follow Obsidian", "跟随 Obsidian"));
          for (const [code, label] of Object.entries(UI_LANGUAGES)) d.addOption(code, label);
          d.setValue(this.plugin.settings.language).onChange(async (value) => {
            this.plugin.settings.language = value;
            if (!await saveViewState(this.plugin)) return;
            if (resolveLanguage(value) !== getCurrentLanguage()) {
              new Notice(tr("Reload Astronote to apply the new language.", "重新启用 Astronote 后界面语言生效。"));
            }
          });
        });
    });

    const switches = new Map();
    const accessSwitch = key => toggle => {
      const plugin = this.plugin;
      switches.set(key,toggle);
      const sync = disabled => {
        for (const [name,item] of switches) item.setValue(plugin.settings[name] === true).setDisabled(disabled);
      };
      toggle.setValue(plugin.settings[key] === true).onChange(enabled => changeWebAccess(plugin,key,enabled,sync));
    };
    add(tr("Automatic web browsing", "自动浏览网页"), setting => {
      setting.setDesc(tr(
        "The model can find tabs, bookmarks and links in the current note, open pages and read them in Web viewer. Searches go to Bing. Page text goes to your model. Pause in any chat.",
        "允许模型查找标签、书签和当前笔记中的链接，在内置浏览器打开并阅读网页。搜索词发给必应，网页正文发给当前模型。可在会话中暂停。"
      )).addToggle(accessSwitch("autoBrowseWeb"));
    });
    add(accessName(), setting => {
      setting.setDesc(accessScope()).addToggle(accessSwitch("enhancedActions"));
    });

    add(tr("Obsidian window","Obsidian 窗口"), setting => {
      setting.setDesc(tr("Allows masked views, tabs, splits and vault tools under your file permissions. Does not enable web browsing. CLI permissions are separate.",
        "允许查看遮罩画面、切换标签和分栏，按文件权限使用本库工具。不会开启网页浏览。CLI 权限独立。")).addToggle(accessSwitch("windowActions"));
    });

    add(studyName(), setting => {
      setting.setDesc(studyDescription()).addToggle(toggle => {
        const sync = disabled => toggle.setValue(this.plugin.settings.studyMode === true).setDisabled(disabled);
        sync(false);
        toggle.onChange(value => changeStudyMode(this.plugin,value,sync));
      });
    });

    add(tr("Audio and video","音频与视频"),setting=>mediaRow(this.plugin,setting));

    // 1. Codex (OpenAI)
    group("1. Codex (OpenAI)");
    add(tr("Codex executable path", "Codex 命令路径"), setting => {
      setting
        .setDesc(tr("On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.", "Windows 上留空时优先使用 npm 安装的 codex.exe，其次使用 VS Code 扩展内置版本，再尝试 codex.cmd 或系统路径。"))
        .addText((t) =>
          t
            .setPlaceholder(tr("Detect Codex CLI automatically", "自动检测本机 Codex CLI"))
            .setValue(this.plugin.settings.vendors.codex.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.codex.cliPath = v.trim();
              await saveViewState(this.plugin);
            })
        );
    });

    // 2. Claude (Anthropic)
    group("2. Claude (Anthropic)");
    add(tr("Connection", "接入模式"), setting => {
      setting
        .addDropdown((d) =>
          d
            .addOption("api", "Anthropic Messages API")
            .addOption("cli", tr("Local claude CLI", "本机 claude CLI"))
            .setValue(this.plugin.settings.vendors.claude.mode)
            .onChange(async (v) => {
              this.plugin.settings.vendors.claude.mode = v;
              await saveViewState(this.plugin);
            })
        );
    });
    this.addApiSettings(
      add,
      "claude",
      tr("{0} API key", "{0} API 密钥", "Anthropic"),
      tr("Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)", "Model（如 claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2）")
    );
    add(tr("claude executable path (CLI mode)", "claude CLI 路径（CLI 模式用）"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(this.plugin.settings.vendors.claude.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.claude.cliPath = v.trim() || "claude";
              await saveViewState(this.plugin);
            })
        );
    });

    // 3. Gemini (Google)
    group("3. Gemini (Google)");
    add(tr("Connection", "接入模式"), setting => {
      setting
        .addDropdown((d) =>
          d
            .addOption("api", tr("Gemini API (OpenAI compatible)", "Gemini API (OpenAI 兼容接口)"))
            .addOption("cli", tr("Local agy CLI", "本机 agy CLI"))
            .setValue(this.plugin.settings.vendors.antigravity.mode)
            .onChange(async (v) => {
              this.plugin.settings.vendors.antigravity.mode = v;
              await saveViewState(this.plugin);
            })
        );
    });
    this.addApiSettings(add, "antigravity", tr("{0} API key", "{0} API 密钥", "Gemini"), tr("Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)", "Model（如 gemini-4-neon / gemini-4-carbon / gemini-3.8-flash）"));
    add(tr("agy executable path (CLI mode)", "agy CLI 路径（CLI 模式用）"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(this.plugin.settings.vendors.antigravity.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.antigravity.cliPath = v.trim() || "agy";
              await saveViewState(this.plugin);
            })
        );
    });

    // 4. Kimi
    group("4. Kimi (Moonshot)");
    add(tr("Connection", "接入模式"), setting => {
      setting
        .addDropdown((d) =>
          d
            .addOption("api", "Moonshot Kimi API")
            .addOption("cli", tr("Local kimi CLI", "本机 kimi CLI"))
            .setValue(this.plugin.settings.vendors.kimi.mode)
            .onChange(async (v) => {
              this.plugin.settings.vendors.kimi.mode = v;
              await saveViewState(this.plugin);
            })
        );
    });
    this.addApiSettings(add, "kimi", tr("{0} API key", "{0} API 密钥", "Moonshot"), tr("Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)", "Model（如 kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3）"));
    add(tr("kimi executable path (CLI mode)", "kimi CLI 路径（CLI 模式用）"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(this.plugin.settings.vendors.kimi.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.kimi.cliPath = v.trim() || "kimi";
              await saveViewState(this.plugin);
            })
        );
    });

    // 5. DeepSeek (深度求索)
    group(tr("5. DeepSeek", "5. DeepSeek (深度求索)"));
    this.addApiSettings(add, "deepseek", tr("{0} API key", "{0} API 密钥", "DeepSeek"), tr("Model (e.g. deepseek-v4-pro / deepseek-flash)", "Model（如 deepseek-v4-pro / deepseek-flash）"));

    // 6. GLM (智谱 AI)
    group(tr("6. GLM (Z.ai)", "6. GLM (智谱 AI)"));
    this.addApiSettings(add, "glm", tr("Z.ai API key", "智谱 API Key"), tr("Model (e.g. glm-5.4 / glm-5.3 / glm-5)", "Model（如 glm-5.4 / glm-5.3 / glm-5）"));

    // 7. MiniMax (稀宇科技)
    group(tr("7. MiniMax", "7. MiniMax (稀宇科技)"));
    this.addApiSettings(add, "minimax", tr("{0} API key", "{0} API 密钥", "MiniMax"), tr("Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)", "Model（如 MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3）"));

    // 8. Qwen (阿里云)
    group(tr("8. Qwen (Alibaba Cloud)", "8. Qwen (阿里云)"));
    this.addApiSettings(add, "qwen", tr("{0} API key", "{0} API 密钥", "DashScope"), tr("Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)", "Model（如 qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash）"));

    // 9. 豆包 (字节跳动)
    group(tr("9. Doubao (ByteDance)", "9. 豆包 (字节跳动)"));
    this.addApiSettings(add, "doubao", tr("Volcengine Ark API key", "火山方舟 Ark API Key"), tr("Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)", "Model（如 doubao-seed-evolving / doubao-seed-2-1-pro-260915）"));

    // 10. Grok (xAI)
    group("10. Grok (xAI)");
    this.addApiSettings(add, "grok", tr("{0} API key", "{0} API 密钥", "xAI"), tr("Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)", "Model（如 grok-4.7 / grok-4.6 / grok-4-fast）"));

    // 11. OpenRouter (聚合网关)
    group(tr("11. OpenRouter", "11. OpenRouter (聚合网关)"));
    this.addApiSettings(add, "openrouter", tr("{0} API key", "{0} API 密钥", "OpenRouter"), tr("Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)", "Model（如 openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra）"));

    // 12. Ollama (本机离线)
    group(tr("12. Ollama (local)", "12. Ollama (本机离线)"));
    this.addApiSettings(add, "ollama", tr("API key (optional for local use)", "API Key（本机运行可留空）"), tr("Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)", "Model（如 qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b）"), tr("No local key required (default http://127.0.0.1:11434/v1)", "本机无需填写 Key（默认 http://127.0.0.1:11434/v1）"));
    const page = sponsorshipPage(this.plugin.manifest?.fundingUrl);
    if (page) {
      group(tr("Project", "项目"));
      add(tr("Support Astronote", "赞助 Astronote"), setting => {
        setting.setDesc(tr("Astronote is free and open source. Sponsorship is optional.", "Astronote 免费开源，赞助完全自愿。"));
        setting.controlEl.createEl("a", {
          text: page.hostname,
          cls: "external-link",
          attr: { href: page.href, target: "_blank", rel: "noopener noreferrer" }
        });
      });
    }
    return groups;
  }

  addApiSettings(add, vendorId, keyLabel, modelDesc, keyPlaceholder) {
    const vcfg = this.plugin.settings.vendors[vendorId];
    add(keyLabel, keySetting => this.renderKeySetting(keySetting, vcfg, keyPlaceholder));

    add(tr("Base URL", "服务地址"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(vcfg.baseUrl || "")
            .onChange(async (v) => {
              if (vcfg.baseUrl!==v.trim() && vcfg.supportsAudio) vcfg.supportsAudio=false;
              vcfg.baseUrl = v.trim();
              await saveViewState(this.plugin);
            })
        );
    });

    add(tr("Model name", "模型名称"), setting => {
      setting
        .setDesc(modelDesc)
        .addText((t) =>
          t
            .setValue(vcfg.model || "")
            .onChange(async (v) => {
              vcfg.model = v.trim();
              await saveViewState(this.plugin);
            })
        );
    });
  }

  renderKeySetting(keySetting, vcfg, keyPlaceholder) {
    if (this.app.secretStorage && typeof SecretComponent === "function" && typeof keySetting.addComponent === "function") {
      keySetting.setDesc(vcfg.apiKey && !vcfg.apiKeySecret
        ? tr("Using a legacy key. Selecting a saved secret removes the old key from plugin settings.", "正在使用旧配置。选择已保存的密钥后，将从插件配置移除旧值。")
        : tr("Choose a secret saved in Obsidian. Astronote stores only its name.", "选择 Obsidian 保存的密钥。插件只保存名称。"));
      keySetting.addComponent((el) => new SecretComponent(this.app, el)
        .setValue(vcfg.apiKeySecret || "")
        .onChange(async (name) => {
          if (!name && !vcfg.apiKeySecret) return;
          if (name && !getVendorKey(this.app, { apiKeySecret: name })) {
            new Notice(tr("Could not read that secret. Previous settings retained.", "无法读取所选密钥，已保留原设置。"));
            return;
          }
          vcfg.apiKeySecret = name || "";
          vcfg.apiKey = "";
          if (!await saveViewState(this.plugin)) return;
          keySetting.setDesc(tr("Choose a secret saved in Obsidian. Astronote stores only its name.", "选择 Obsidian 保存的密钥。插件只保存名称。"));
        }));
    } else if (vcfg.apiKeySecret) {
      keySetting.setDesc(tr("Use a version of Obsidian with secret storage to read this key.", "请用支持密钥管理的 Obsidian 版本读取此密钥。"));
    } else {
      keySetting.setDesc(tr("This version lacks secret storage. Your key will be saved in the plugin's data.json.", "当前版本不支持密钥管理，密钥将保存在插件 data.json 中。"))
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder(keyPlaceholder || tr("Enter your API key", "填入官方 API Key"))
            .setValue(vcfg.apiKey || "")
            .onChange(async (v) => {
              vcfg.apiKey = v.trim();
              await saveViewState(this.plugin);
            });
        });
    }
  }
}

module.exports = { MultiAISettingTab };
