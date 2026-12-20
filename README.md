# Astral for Obsidian

English · [简体中文](README.zh-CN.md)　|　[Download ZIP](https://github.com/Haota-Chou/astral/releases/download/3.3.0/Astral-3.3.0.zip) · [v3.3.0](https://github.com/Haota-Chou/astral/releases/tag/3.3.0)

Astral is a lightweight **agent harness for Obsidian desktop**. Select a passage, ask a question, and keep the source in view. When the answer depends on other notes, let a model search your workspace, compare the evidence, and propose edits for your review.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-dark.png">
  <img src="docs/images/en-light.png" alt="A sample note asks why star trails differ in length. The Astral sidebar uses a spinning record to explain the effect." width="100%">
</picture>

*A sample note and conversation in the English sidebar. Astral follows your Obsidian theme.*

## How Astral works

- **With a model API or Ollama**, Astral runs the tool loop. A model that supports tool calls can ask to list folders, search text, read files, write changes, or ask you a question. Astral checks the selected permission, runs allowed tools, and returns their results to the model. Each turn is limited to six model requests.
- **With a local CLI**, Astral sends the prompt and selected context to Codex, Claude, Antigravity, or Kimi. The CLI runs the agent and enforces its own permissions. Astral displays progress and can resume supported local sessions.

## What you can do

- **Read a paper.** Select a paragraph and click **Quote** to attach it to a draft. For a chart, run **Capture a region and ask AI** from the command palette and review the attachment before sending.
- **Pick up a project.** Browse recent local Codex, Antigravity, or Kimi conversations by project or date. Check the folder at the bottom left before sending a request that needs file access.
- **Revise a note.** Ask for a comparison in read-only mode. Copy the answer or use **Insert into note** to insert Markdown at the cursor. Insertion replaces the active selection, so move the cursor to a blank line to keep your original text.

## Install or update

Astral runs on **Obsidian desktop**. The manifest declares 1.5.0 as the minimum version. Tested on Windows 11 with Obsidian 1.15.1. macOS and Linux have not been tested on hardware.

1. Download [Astral-3.3.0.zip](https://github.com/Haota-Chou/astral/releases/download/3.3.0/Astral-3.3.0.zip). Extract the entire `multi-ai-sidebar` folder into your vault’s `.obsidian/plugins/` directory.
2. Refresh **Settings → Community plugins** and enable **Astral**. If it doesn't appear, restart Obsidian and check the directory structure below.
3. Search the command palette for **Open Astral sidebar**. The top-left menu switches providers. The gear opens settings.

```text
Your vault/
└── .obsidian/
    └── plugins/
        └── multi-ai-sidebar/
            ├── main.js
            ├── manifest.json
            └── styles.css
```

### Interface language

Astral supports **English · 简体中文 · 繁體中文 · 日本語 · 한국어 · Español · Français · Deutsch** in one download.

By default, Astral follows Obsidian. Traditional Chinese is selected for Taiwan, Hong Kong, Macao, and explicit Hant locales. Other Chinese locales use Simplified Chinese. Unsupported languages fall back to English.

To choose a language for this vault, open **Settings → Astral → Interface language**. Finish active tasks and save any drafts, then disable and re-enable Astral or restart Obsidian. Your notes and conversation history keep their original text. The selected model or CLI controls the language of its own output.

**Upgrading?** Let active tasks finish and back up `data.json`. Disable the plugin, replace only the three files above, and enable it again. Keep the directory name `multi-ai-sidebar`. Use the release ZIP for installation. GitHub’s automatic source archive has a different directory layout.

## Connect one provider

Pick one path. Astral does not bundle a model, account, subscription, or API credits. Cloud services may require a login or charge for usage.

| Start with | Setup |
| --- | --- |
| An existing Codex CLI | Check that `codex` works in your terminal. Select **Codex**. If Windows auto-detection fails, enter the executable path under **Codex executable path**. |
| Local Ollama | Start Ollama with a downloaded model. Choose **Ollama**, keep `http://127.0.0.1:11434/v1`, click the model name below the input, and choose **Sync local Ollama models**. Pick a model you have installed. The default local endpoint needs no key. |
| A hosted API | Select a provider, configure its key and base URL, then sync the model list or enter an exact model ID. For Claude, Gemini, and Kimi, choose API or CLI mode first. |

<details>
<summary>All 12 provider options and local session support</summary>

| Provider | Connection | Local CLI history |
| --- | --- | --- |
| Codex | `codex` CLI | Resume supported |
| Claude | Anthropic Messages API or `claude` CLI | No CLI import |
| Gemini | Compatible API or Antigravity’s `agy` CLI | Resume `agy` sessions |
| Kimi | Moonshot API or `kimi` CLI | Resume supported |
| DeepSeek, GLM, MiniMax, Qwen, Doubao, Grok, OpenRouter | Provider-specific compatible APIs | Plugin conversations |
| Ollama | Local compatible API | Plugin conversations |

Image input, tool calls, reasoning controls, and fast mode depend on the model and connection. Presets do not guarantee account access. Local history import depends on the CLI log format.

</details>

### Try a first question

Select “Why are some star trails shorter?” in a scratch note. Click **Ask AI** and enter this prompt.

> Explain it using a spinning record. What stays the same for two points on the record, and what differs?

Check whether the answer distinguishes the angle of rotation from the distance traveled. Try “What if I double the exposure time?” as a follow-up. Move your cursor to where you want the explanation, then choose **Insert into note**.

| Action | Shortcut |
| --- | --- |
| Ask about selected text | Selection toolbar or `Ctrl / Cmd + L` |
| Send or add a line break | `Enter` or `Shift + Enter` |
| Queue another message during a run | `Enter` |
| Interrupt the current run and send a new instruction | `Ctrl / Cmd + Enter` |

Queued messages keep the note, model, and workspace selected when you queued them. Switching notes won't attach the new page to a waiting message. Stopping a run does not undo a completed file operation.

## File permissions

New installations start in **read-only mode** with automatic note attachment off. Upgrades retain previous settings. The permission selector is at the bottom right.

| Mode | API | Local CLI |
| --- | --- | --- |
| Chat only | No workspace tools or automatic note context. Manual attachments still go to the provider. | Refuses to start |
| Read only / Plan mode | List, search, and read files | Codex uses its read-only sandbox. Other CLIs are asked to use native plan mode. |
| Ask to write / Ask per turn | Review each proposed file write | Approve a whole turn before launch. It may edit multiple files and run commands. |
| Workspace write | Allow writes in the selected directory | Use the CLI’s editing mode. The CLI enforces its own boundaries. |
| Full access | Still uses Astral’s workspace tools | May relax sandboxing or skip approval. Use only in trusted projects. |

> **Read-only still allows file access.** To discuss just one paragraph, choose API chat-only mode and quote it manually. CLI plan mode is not OS-level isolation. Test write permissions in a disposable folder first.

### What leaves your machine

- **Requests.** Astral sends prompts and model-list requests to the configured endpoint or hands work to a local CLI. A local CLI may still contact a cloud service. API turns include up to 14 recent messages. Outside chat-only mode, the prompt includes the workspace path. Tool calls can return file contents and search results.
- **Attachments.** Enabling **Attach current note** adds the file path and the first 6,000 characters. A manual quote keeps up to 6,000 characters. Text attachments are limited to 512 KiB and 16,000 characters. Image files are limited to 10 MiB. If region capture fails, Astral tries to extract text from the selection. Check the preview before sending.
- **Local state.** The plugin’s `data.json` contains settings, workspace paths, and conversations. It may contain excerpts, tool arguments, and small images. Where supported, select a key from [Obsidian SecretStorage](https://docs.obsidian.md/plugins/guides/secret-storage). Legacy keys stay in place until you select a valid secret. Older versions of Obsidian may store keys in plain text.
- **Outside the vault.** To discover models and resume sessions, Astral can read relevant configuration and logs under `.codex`, `.gemini`, and `.kimi-code` in your home directory. It can also access your selected external workspace. CLI image attachments and some output pass through the system temp directory.

If you sync notes with Git, ignore `.obsidian/plugins/multi-ai-sidebar/data.json`. Adding an ignore rule does not remove an already tracked file from history. Never include API keys, session logs, or complete configuration files in an issue.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| CLI not found | Run it in a terminal, set its absolute executable path in Astral, and restart Obsidian. |
| Model not found or HTTP 404 | Check the base URL and model ID. Try **Sync account models** or **Custom model ID**. |
| Missing local history | Refresh the conversation menu for the relevant provider. The list caches up to 40 recent local sessions for 30 seconds. |
| No image after region selection | Paste a screenshot and check that the model and connection support image input. |

## Development and license

The JavaScript source loads directly in Obsidian. There is no build step. Run these checks from the repository root with Node.js 24. Tests use simulated files and requests and need no API key or personal vault.

```sh
node --check main.js
node --test tests/astral.test.cjs
```

[Report a reproducible issue](https://github.com/Haota-Chou/astral/issues) with your OS, Obsidian version, plugin version, connection type, and expected behavior.

Released under the [MIT license](LICENSE). Provider names and logos belong to their respective owners. Astral is an independent project unaffiliated with Obsidian or any model provider.
