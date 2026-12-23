# <img src="docs/images/astral.svg" width="36" height="36" alt=""> Astronote

English · [简体中文](README.zh-CN.md) · [**Add to Obsidian**](https://community.obsidian.md/plugins/multi-ai-sidebar) · [15-second demo](docs/images/en-demo.gif) · [Manual install · 3.5.3](https://github.com/Haota-Chou/astronote/releases/tag/3.5.3) · [**Sponsor via Afdian**](https://ifdian.net/a/apocalypse303)

**Ask about a PDF figure in Obsidian desktop, then click the reply’s source to find the figure again.** Save the answers you want to keep as a Markdown note linked to the original page. Review changes line by line before editing an existing note.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-dark.png">
  <img src="docs/images/en-light.png" alt="A position error plot highlighted in a PDF beside a reply explaining why only the green line drops at 30 seconds. The source links back to page 1." width="100%">
</picture>

*Clicking “GNSS.pdf · p. 1” under the reply briefly highlights the selected area. The demo uses simulated data and a sample reply.*

<details>
<summary>Watch the full workflow in 15 seconds</summary>

![Select a PDF graph, ask a question, return to the figure, then edit and save a linked note.](docs/images/en-demo.gif)

</details>

## Try it with a figure

Open a PDF and run **Capture a region and ask AI**. Drag around the plot and its legend. Pick a model that accepts images and ask a specific question, such as “Why does only the green line drop at 30 s?”

Already working in a terminal? Resume a local **Codex, Claude Code, Antigravity or Kimi** session from the session library. You can also connect a model API or Ollama. Astronote runs on desktop only.

### Check an edit before applying it

Suppose your note says both curves return to zero. Select the sentence, click **Insert into note** under the reply and choose **Replace selection**. The preview shows the original in red and the proposed text in green. Cancel to keep your note as it was.

<img src="docs/images/en-review.png" alt="The review dialog compares the original sentence with a proposed explanation and offers Cancel and Apply changes." width="680">

This preview covers edits made through the plugin. Files edited directly by an external CLI follow that tool’s permission settings.

## Cost and support

Astronote is free and open source under the [MIT license](LICENSE). You do not need an Astronote account. All features are available without a donation. You can use a local model through Ollama. Other providers may require an account, an API key or a paid plan.

If Astronote has been useful, [buy me a coffee on Afdian](https://ifdian.net/a/apocalypse303).

You can also [report a problem](https://github.com/Haota-Chou/astronote/issues) with a minimal example or help review a translation. Please remove personal notes, prompts and credentials from examples.

## How Astronote works

- **With a model API or Ollama**, Astronote runs the tool loop. A model that supports tool calls can ask to list folders, search text, read files, write changes, or ask you a question. Astronote checks the selected permission, runs allowed tools, and returns their results to the model. Each turn is limited to six model requests.
- **With a local CLI**, Astronote sends the prompt and selected context to Codex, Claude, Antigravity, or Kimi. The CLI runs the agent and enforces its own permissions. Astronote displays progress and can resume supported local sessions.

## From a passage to a research note

1. **Quote a passage or capture a PDF figure.** Select text and choose **Quote**, or run **Capture a region and ask AI** from the command palette. Draw within one PDF page. Click the thumbnail to check the full attachment before sending it to a model that accepts images. Astronote records the file, page and region when available. A selection across pages, an embedded view or an incomplete render may yield just an image or text.
2. **Check the sources for a turn.** Expand the list under a reply. Select a note to find a passage, or a PDF to return to its page and briefly highlight the region. A magnifying glass marks a search hit. The list records manual quotes, the attached active note and successful API file tool results. It does not verify individual claims. External files open as previews in the matching workspace.
3. **Review edits.** Choose **Insert into note** to keep selected text and insert below it, or explicitly choose to replace it. Inspect the line changes before applying or canceling. API writes in confirmation mode also show the full paginated diff. Reopen the preview if the target changed.
4. **Save a research note.** Use the notebook icon in the header or **Save this reply**. Select the turns to include, check the outline and source links, then edit the Markdown draft. Editing locks the selection to preserve your changes. The new note uses the default notes folder and takes a numbered suffix if its name is taken. This local conversion makes no additional model request. PDF links open the page. Region coordinates use percentages of page width and height from the upper left.

### Resume a project or undo changes

- Open **Session library** in the header. Combine terms from project paths, provider names, titles and saved messages. Use the star to pin favorites and the folder button to group by project. The library also indexes up to 40 recent sessions each from Codex, Claude Code, Antigravity and Kimi. Unimported sessions are searchable by metadata only. Changing workspace or switching to CLI mode requires confirmation. Resuming sends no prompt.
- **Undo last Astronote change** previews the reverse diff for editor inserts, API file writes and newly created research notes. Unchanged new files can be moved to trash. Undo history is held in memory for up to eight operations, fewer for large files. Undo stops if the content changed. Reloading the plugin clears the history.
- **Native CLI commands** follow the CLI’s own permissions. Astronote can request approval for a turn but cannot intercept or undo individual writes made by a CLI.

## Install or update

Astronote runs on **Obsidian desktop**. The manifest declares 1.5.0 as the minimum version. Tested on Windows 11 with Obsidian 1.15.1. macOS and Linux have not been tested on hardware.

1. Choose **Add to Obsidian** on the [community page](https://community.obsidian.md/plugins/multi-ai-sidebar) or find Astronote in **Settings → Community plugins → Browse**. If the listing is missing, download the three files shown below from the [3.5.3 release](https://github.com/Haota-Chou/astronote/releases/tag/3.5.3) into `.obsidian/plugins/multi-ai-sidebar/` in your vault.
2. Refresh **Settings → Community plugins** and enable **Astronote**. If it doesn't appear, restart Obsidian and check the directory structure below.
3. Search the command palette for **Open Astronote sidebar**. The top-left menu switches providers. The gear opens settings.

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

Astronote supports **English · 简体中文 · 繁體中文 · 日本語 · 한국어 · Español · Français · Deutsch** in one download.

By default, Astronote follows Obsidian. Traditional Chinese is selected for Taiwan, Hong Kong, Macao, and explicit Hant locales. Other Chinese locales use Simplified Chinese. Unsupported languages fall back to English.

To choose a language for this vault, open **Settings → Astronote → Interface language**. Finish active tasks and save any drafts, then disable and re-enable Astronote or restart Obsidian. Your notes and conversation history keep their original text. The selected model or CLI controls the language of its own output.

**Upgrading?** Let active tasks finish, back up `data.json` and check for updates under Community plugins. For a manual update, disable the plugin, replace only the three files above and enable it again. Keep the directory name `multi-ai-sidebar` to retain your settings and conversations.

## Connect one provider

Pick one path. Astronote does not bundle a model, account, subscription, or API credits. Cloud services may require a login or charge for usage.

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
| Claude | Anthropic Messages API or `claude` CLI | Resume local Claude Code sessions (3.6.0+) |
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

### Assignable commands

Search for **Astronote** under **Settings → Hotkeys** or run a command from the command palette. All ten commands are unbound by default. Look for the four-point star and orbit on the ribbon and sidebar tab.

| New command | Behavior |
| --- | --- |
| New chat | Keep previous conversations and start a chat with the current provider |
| Focus chat input | Reveal the sidebar and continue your draft |
| Preview inserting the latest reply | Review changes in a Markdown note before applying them |
| Stop current generation | Stop only the current chat and leave other runs active |

You can also open the sidebar, quote a selection, capture a region, browse sessions, save a research note or undo the last Astronote edit.

### Composer shortcuts

| Action | Shortcut |
| --- | --- |
| Ask about selected text | Selection toolbar or assign **Quote selection in Astronote** under **Settings → Hotkeys** |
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
| Full access | Still uses Astronote’s workspace tools | May relax sandboxing or skip approval. Use only in trusted projects. |

> **Read-only still allows file access.** To discuss just one paragraph, choose API chat-only mode and quote it manually. CLI plan mode is not OS-level isolation. Test write permissions in a disposable folder first.

### What leaves your machine

- **Requests.** Astronote sends prompts and model-list requests to the configured endpoint or hands work to a local CLI. A local CLI may still contact a cloud service. API turns include up to 14 recent messages. Outside chat-only mode, the prompt includes the workspace path. Tool calls can return file contents and search results.
- **Attachments.** Enabling **Attach current note** adds the file path and the first 6,000 characters. A manual quote keeps up to 6,000 characters. Text attachments are limited to 512 KiB and 16,000 characters. Image files are limited to 10 MiB. If region capture fails, Astronote tries to extract text from the selection. Check the preview before sending.
- **Local state.** The plugin’s `data.json` contains settings, workspace paths, favorites, source locations and conversations. It may contain excerpts, tool arguments, and small images. Where supported, select a key from [Obsidian SecretStorage](https://docs.obsidian.md/plugins/guides/secret-storage). Legacy keys stay in place until you select a valid secret. Older versions of Obsidian may store keys in plain text.
- **Claude Code (3.6.0+).** Opening the library reads excerpts from main transcripts in `~/.claude/projects/` for project paths and titles. An absolute `CLAUDE_CONFIG_DIR` overrides the parent directory. Selecting a session saves up to 28 recent text messages from the last 4 MiB in the plugin’s `data.json`. Sending a follow-up uses `claude --resume` and appends to the original session. Other providers do not require Claude Code. Claude web chats are outside the scope of this feature.
- **Outside the vault.** To discover models and resume sessions, Astronote can read relevant configuration and logs under `.codex`, `.gemini`, and `.kimi-code` in your home directory. It can also access your selected external workspace. CLI image attachments and some output pass through the system temp directory. Opening the session library refreshes the four supported local indexes.
- **Search and clipboard.** The search tool accepts a relative folder. Otherwise it starts at the workspace root and stops after 20 matches. Copy writes the selected reply to the clipboard on click. Pasting attachments only handles files you paste into the composer.
- **Windows CLI.** Prefer a native executable. Batch launchers reject line breaks, quotes and shell metacharacters. If prompted, select the CLI’s `.exe` path.

If you sync notes with Git, ignore `.obsidian/plugins/multi-ai-sidebar/data.json`. Adding an ignore rule does not remove an already tracked file from history. Never include API keys, session logs, or complete configuration files in an issue.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| CLI not found | Run it in a terminal, set its absolute executable path in Astronote, and restart Obsidian. |
| Model not found or HTTP 404 | Check the base URL and model ID. Try **Sync account models** or **Custom model ID**. |
| Missing local history | Refresh the conversation menu for the relevant provider. The list caches up to 40 recent local sessions for 30 seconds. |
| No image after region selection | Paste a screenshot and check that the model and connection support image input. |

## Development and license

Run these commands in the repository root with Node.js 24. The build checks the syntax and manifest, then copies `src/astronote.js` and `src/astronote.css` byte for byte to `main.js` and `styles.css` in the root. The tests use fixtures and require no API keys or personal vault.

```sh
npm ci
npm run build
npm test
```

[Report a reproducible issue](https://github.com/Haota-Chou/astronote/issues) with your OS, Obsidian version, plugin version, connection type, and expected behavior.

Released under the [MIT license](LICENSE). Provider names and logos belong to their respective owners. Astronote is an independent project unaffiliated with Obsidian or any model provider.
