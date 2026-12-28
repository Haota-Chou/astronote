# <img src="docs/images/astral.svg" width="36" height="36" alt=""> Astronote

English · [简体中文](README.zh-CN.md) · [**Add to Obsidian**](https://community.obsidian.md/plugins/multi-ai-sidebar) · [Manual install](https://github.com/Haota-Chou/astronote/releases/latest) · [**Sponsor via Afdian**](https://ifdian.net/a/apocalypse303)

**Work on your notes in Obsidian desktop with local AI agents, hosted models or Ollama.**

Astronote brings your command-line sessions and model conversations into the sidebar. Pick up a discussion you started in the terminal, check it against your notes, then save selected exchanges as Markdown with links back to the sources. Choose any one of these connections to get started.

- **Local agents** — Use an existing Codex, Claude Code, Antigravity or Kimi CLI installation.
- **Model APIs** — Connect Claude, Gemini, DeepSeek, Qwen, OpenRouter or another supported provider. Models with tool support can search, read and edit files within the permissions you grant.
- **Local models** — Connect to Ollama and choose a model you have downloaded.

## Pick up a project in the session library

Suppose you analyzed two field trials with Codex. A few days later, while writing the report, you need to check which samples were excluded. Open the **Session library**, find the project and resume the original conversation with its context intact.

The library opens inside the Astronote sidebar. Start typing immediately or continue working in your note. Press `Esc` or click the space around the panel inside the sidebar to close it. You can reopen it during the transition. Astronote skips these animations when your system requests reduced motion.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-sessions-dark.png">
  <img src="docs/images/en-sessions-light.png" alt="Five sample conversations with Codex, DeepSeek, Ollama, Kimi and Qwen grouped under Field trials and Literature review." width="680">
</picture>

*Sample sessions. Use the folder button to group them by project and the star to mark favorites. Each conversation keeps its own context.*

- **Find and resume a session.** Combine keywords from project paths, providers, titles and saved messages. Sessions you have yet to import are searchable by metadata only. Astronote asks before switching workspaces or entering CLI mode. Opening a session sends no prompt.
- **Work in parallel.** Several sessions can run at once. Press `Enter` during a task to queue a follow-up in the same session. The message keeps the note context, model and workspace you selected, even if you switch notes.
- **Local session history.** Resume conversations from Codex, Claude Code, Antigravity, or Kimi CLI. The library indexes up to 40 recent sessions per CLI.

## Turn a discussion into a research note

Suppose your draft says “The error was lower on the second run.” Select the sentence, choose **Quote** and ask a model with tool support to check the original records.

> Compare the two notes in the Field trials folder. List the sampling rate, time range and exclusion criteria for each run. Mark missing details as “not recorded” and cite the relevant note.

1. **Check the evidence.** Expand the sources under the reply. A note link takes you back to the quoted passage. A magnifying glass marks a search hit. If the trials excluded different samples, you can qualify the comparison in your report.
2. **Revise the passage.** Choose **Insert into note** to keep the selection and add the reply below it. Or choose **Replace selection** and review the changes line by line. Reopen the preview if the original text changes.
3. **Save a separate note.** Use the notebook icon in the header or **Save this reply**. Pick the exchanges to keep, then edit the Markdown draft with its question index and source links. Astronote assembles it locally without another model request.

Editing the draft locks the selection of exchanges to preserve your changes. The new note goes in your default notes folder. Astronote adds a number if the name is taken.

<details>
<summary>Preview an edit and see what you can undo</summary>

The original text appears in red and the proposed revision in green. API writes in confirmation mode also show the complete diff, with pagination for long files.

<img src="docs/images/en-review.png" alt="The review dialog compares the original sentence with a proposed explanation and offers Cancel and Apply changes." width="680">

**Undo last Astronote change** previews the reverse diff for editor inserts, API file writes and new research notes. An unchanged new file can be moved to trash. Undo stops if the file has changed. History stays in memory for up to eight operations, fewer for large files, and clears when the plugin reloads.

A CLI controls its own file operations. Astronote cannot intercept or undo individual edits made directly by a CLI.

</details>

<details>
<summary>Reading a paper? Return from a reply to the original PDF figure (15-second demo)</summary>

Select a model that accepts images. Run **Capture a region and ask AI**, draw around a figure or equation on one page and click the thumbnail to check the attachment. Click the page link under the reply to return to the PDF. Astronote briefly highlights the region when coordinates are available.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-dark.png">
  <img src="docs/images/en-light.png" alt="A position error plot highlighted in a PDF beside a reply explaining why only the green line drops at 30 seconds. The source links back to page 1." width="100%">
</picture>

![Select a PDF graph, ask a question, return to the figure, then edit and save a linked note.](docs/images/en-demo.gif)

The demo uses simulated data and a sample reply. Selections across pages, embedded views and incomplete renders may yield only an image or text. PDF links in saved notes open the page. Region coordinates use percentages of page width and height from the upper left.

</details>

## What the model can access

- **Model API or Ollama.** Astronote checks permissions before running tools to list folders, search, read or write files. A model can also ask you a question. Each turn is limited to six model requests.
- **Local CLI.** Astronote passes the prompt and selected context to the CLI and displays its progress. The CLI uses its own permissions and may contact a cloud service.
- **Sources.** Links reflect manual quotes, the attached active note and successful API file tool results. Use them to verify claims against the original material. External files open as previews in the matching workspace.

## Cost and support

Astronote is free and open source under the [MIT license](LICENSE). You do not need an Astronote account. All features are available without a donation. You can use a local model through Ollama. Other providers may require an account, an API key or a paid plan.

If Astronote has been useful, [buy me a coffee on Afdian](https://ifdian.net/a/apocalypse303).

You can also [report a problem](https://github.com/Haota-Chou/astronote/issues) with a minimal example or help review a translation. Please remove personal notes, prompts and credentials from examples.

## Install or update

Astronote runs on **Obsidian desktop**. The manifest declares 1.5.0 as the minimum version. Tested on Windows 11 with Obsidian 1.15.1. macOS and Linux have not been tested on hardware.

1. Choose **Add to Obsidian** on the [community page](https://community.obsidian.md/plugins/multi-ai-sidebar) or find Astronote in **Settings → Community plugins → Browse**. If the listing is missing, download the three files shown below from the [latest release](https://github.com/Haota-Chou/astronote/releases/latest) into `.obsidian/plugins/multi-ai-sidebar/` in your vault.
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

### Try it with a scratch note

Select “Why are some star trails shorter?” in a scratch note. Click **Ask AI** and enter this prompt.

> Explain it using a spinning record. What stays the same for two points on the record, and what differs?

Check whether the answer distinguishes the angle of rotation from the distance traveled. Try “What if I double the exposure time?” as a follow-up. Move your cursor to where you want the explanation, then choose **Insert into note**.

### Check a reference without leaving the chat

Follow `[[Note#Section]]` or `[Diagram](Report.pdf#page=2)` in a reply to open the relevant heading or page. Use `Ctrl`-click (`Cmd`-click on macOS) or middle-click for a new tab. For a quick look at a note, enable Obsidian’s **Page preview** core plugin and hover using your usual modifier. Right-click to open a document side by side or copy an internal link in your vault’s link format.

- Relative links use the note quoted or automatically included in that turn. If names overlap, the vault’s link format helps distinguish them. To name a file next to the cited note explicitly, use `[[./Appendix/Checks]]`.
- The sources below a reply reflect material attached or retrieved for the turn. Check links written by the model against the original. Scroll up while a reply streams, then jump to the bottom to follow new text again.
- Document links open existing notes, PDFs, canvases and supported images in this vault. Local absolute paths and `file:///` links must point inside the vault. Plain text stays plain text. A missing link never creates a note.
- Each chat keeps its unsent text and attachments while you switch chats in the same sidebar. Save important drafts before closing the view, reloading the plugin or restarting. In session search, use the arrow keys to move, `Enter` to open and `Esc` to leave.

**Find a passage in a long chat.** A search that matches saved message text shows an excerpt in the session library. Open the result to jump to that message. Use the up and down arrows to move between matching messages, choose **Results** to return to the list, or jump to the latest message. When you scroll up, new replies leave your reading position alone. Click the round ↓ above the composer to return to the bottom and follow new replies. Reading positions last while you switch conversations in the same sidebar.

**Copy a line reference.** A regular internal link uses a unique heading or block ID on that line when possible. Otherwise the line number appears beside the link, as in `[[Field notes]] · L42`. To reopen that line from an Astronote reply, choose **Copy line link for Astronote** when available. A conflicting heading such as `L42` takes precedence. Copying a link leaves the note unchanged. In Reading view, Astronote briefly outlines a linked table row when it can identify the row.

### Assignable commands

Search for **Astronote** under **Settings → Hotkeys** or run a command from the command palette. All eleven commands are unbound by default. Look for the four-point star and orbit on the ribbon and sidebar tab.

| New command | Behavior |
| --- | --- |
| New chat | Keep previous conversations and start a chat with the current provider |
| Focus chat input | Reveal the sidebar and continue your draft |
| Jump to latest message | Return to the end of this chat and keep your draft |
| Preview inserting the latest reply | Review changes in a Markdown note before applying them |
| Stop current generation | Stop only the current chat and leave other runs active |

You can also open the sidebar, quote a selection, capture a region, browse sessions, save a research note or undo the last Astronote edit.

### Ask about a page in Obsidian

Enable [Web viewer](https://help.obsidian.md/plugins/web-viewer) in Obsidian’s desktop core plugins. Use the main pane in the same window. Automatic note attachment pauses while a web page is active.

**Automatic browsing.** Open the gear in the sidebar and enable **Automatic web browsing** once. It starts off and remembers your choice. Ask it to compare two sources or find a site by name, even with no web tab open. Pause or resume in this chat with **Auto browse** or the attachment menu. Switch it off in settings to revoke access.

**Web · No page text** means the browser only found links or previews, or could not retrieve the page text in this turn. Expand the activity row to see the steps. Ask it to open the original and verify the details before citing them.

Compare open web tabs, check several results from the same search, locate a phrase in a long article, follow external references, expand details or switch between content tabs. You can also read a course chapter by chapter. Results depend on the text, links and standard controls the site exposes.

The model can find matching tabs, bookmarks, links in the current note and visible links on the active page. It can search Bing, refine its query, choose a result or visit a public HTTPS site or a web address you supply. Page text is not attached by default. Searches go to Bing. Sites use your Web viewer session. Matching titles, snippets and readable text go to the model. Chat-only mode skips note contents. An explicit page quote or a request not to browse withholds the automatic tool.

Use a tool-capable chat API or an MCP-capable Codex CLI for native calls. Other CLI connections rely on formatted text requests in the same provider session. Each step may use additional model tokens. Avoid placing credentials or private information in queries. Stopping cannot recall data already sent.

**Web and vault actions.** Choose **Web and vault actions** from the permission menu at the bottom right of the sidebar. Review the scope and choose **Enable**. The same option is available in settings. It starts off. Enabling it also enables automatic browsing and preserves file permissions. Pause both tools in the attachment menu for this chat. Disabling the extra tools leaves automatic browsing available. Turning off automatic browsing disables both.

- With these actions enabled, a direct request such as “Read the current web page” without attachments can include an excerpt from the foreground viewer with your question. An explicit request to open and read one public HTTPS page can open the supplied link directly or reuse the matching tab. Only the original request supplies the address for this step. Printed tool examples in replies cannot trigger it.
- To limit a read, say “Read the current page title” or “Only translate the selection on this page.” For these requests only the title or the visible selection (up to 6,000 characters) is shared. No selection means no substitute page text. Further browsing is unavailable for that turn. For a reliable pause, use the attachment menu before sending.
- A request for dropdown options can include the controls. If an API model simply returns the same question and verified list as a choice, the sidebar shows those labels directly without making a selection. Opening a tab alone or sending an unrelated message does not share its contents. Pause automatic browsing for this chat to opt out.
- Ask for a comparison of page 2 and the second worksheet of an annual report, or filter a table by year and append the differences to the current note. The model can inspect standard controls, expand sections, search a site and read direct PDF, DOCX, PPTX, XLSX and CSV links up to 24 MiB. Visual models can also request the visible web tab or a single PDF page as an image. Some embedded frames, custom controls, redirects and protected links are unavailable.
- With this vault as the active workspace, the model can also inspect open files, editor selections, aliases, tags, headings, outgoing links and backlinks. It can open notes and PDFs. Write access enables Markdown creation, appending and exact replacements with the existing edit history. Read-only mode excludes note edits, trash and commands. Chat-only mode excludes vault tools.
- To read or open specific material, try [[Project#Results]], [[Log#^ex1]] or [[Report.pdf#page=2|Table]]. A section includes its subsections. Repeated headings or conflicting page numbers require clarification. Edits still use the actual vault path.
- If a compatible API explicitly rejects its first set of tool images as unsupported, the plugin keeps the extracted text and completed actions and makes one text-only request. It never strips an image you attached. Scans without text still require an image-capable model.
- Review the target of a submission, outbound action, move to local trash or command above the composer. Approve once, press Esc or choose **Cancel**. Requests expire after 90 seconds. Sites define their own control behavior and may receive queries and filters. Use trusted sites, keep sensitive data out of prompts and review existing form contents. Commands run through their owning plugins. CLI processes have separate permissions.
- To share one file, use **+** or drop a file from the desktop. This works with automatic tools off. PDF, DOCX, PPTX and XLSX attachments include up to 16,000 characters or 48 pages, whichever comes first. Longer files carry an **Excerpt** label. A single scanned PDF page appears as an image preview. Remove it before sending if needed.

The following manual options also work with automatic browsing off.

**Browse a site.** Choose **Connect tab** and review the site before selecting **Allow browsing**. You can also ask “Read all chapters in this course and list each exercise” and select **Allow and send**. Ask follow-up questions in the same chat. Expand **Web browsing** in the reply to check the steps. Click × on **Connected** to disconnect. Changing the main tab, chat, provider or site ends the connection.

- Manual connections expire on restart. While connected, questions sent from the composer include page text, host, titles and available link labels for the selected model. An explicit web quote takes precedence. Stop interrupts the current task. A loaded page may remain open and material already sent cannot be recalled. Step history can contain titles. Your model provider and local CLI may retain conversations.
- A request to read all chapters can preload up to six pages including the index. Asking for the full page can read up to four 6,000-character chunks. Codex CLI and tool-capable chat APIs can also choose links, scroll, turn pages, go back or request more text. Each turn allows up to 16 operations and 48,000 characters of body text. Models can stop earlier. With a manual connection other CLIs receive the initial scan of up to three pages or two chunks.
- Codex CLI uses a temporary loopback tool for the turn. The client must support per-tool MCP approvals. Global configuration stays unchanged. Same-origin links open in this tab. Sites may register views or reading progress. A manual connection cannot open arbitrary URLs and ends on leaving the origin. Manual and basic automatic browsing exclude form input. Enhanced tools also exclude arbitrary scripts and automated sign-in. Connect only on trusted pages and review the model's own file and command permissions.
- Same-origin embedded text may be readable. Cross-origin frames, video, scans and restricted courseware may require copying a passage or capturing a region for an image-capable model. If a page changes during a read, edit any unsent draft in the paused queue before retrying.

**Quote once.** Select a passage, then use **Quote current web page** above the input or in the paperclip menu. With no selection, the plugin looks for readable text. Click the attachment to preview it or × to remove it. You can also ask “Summarize this page” and choose **Quote and send** or **Send question only**. Esc returns to editing. Without a connection ordinary questions do not read a page. Manual quotes are limited to 6,000 characters and saved with the chat.

### Composer shortcuts

| Action | Shortcut |
| --- | --- |
| Ask about selected text | Selection toolbar or assign **Quote selection in Astronote** under **Settings → Hotkeys** |
| Attach another note | Type `@` and search by file name, folder or alias. You can also choose **Quote a vault note** in the paperclip menu |
| Quote one section | Type `@Field notes#Equipment` or choose **# Section** in the picker. Use `@#` to list headings in the active note. Check the folder when names overlap |
| Pick a note | Move with `↑` / `↓`, add with `Enter` or `Tab`, cancel with `Esc`. Choosing a note leaves the question unsent |
| Drop a note | Drag one Markdown note from the same window’s file explorer into the composer. Hold `Alt` on drop to insert just the link |
| Send or add a line break | `Enter` or `Shift + Enter` |
| Queue another message during a run | `Enter` |
| Interrupt the current run and send a new instruction | `Ctrl / Cmd + Enter` |

The picker searches metadata. It reads the file only after you confirm. A section includes its heading and nested subsections up to the next heading of the same or higher level. The chip shows when a quote is limited to the first 6,000 characters of the selected range. Choosing a section of the active note skips automatic inclusion of that same file for this message. Your preference stays in place.

Click an attachment to check the source or use its × to remove it. The × on the automatic note chip turns off automatic attachment. You can turn it back on in the paperclip menu. The suggested questions in a new chat fill in an editable draft.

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
- **Outside the vault.** To discover models and resume sessions, Astronote can read relevant configuration and logs under `.codex`, `.gemini`, and `.kimi-code` in your home directory. It can also access your selected external workspace. CLI image attachments and some output pass through the system temp directory. Opening the session library refreshes the local indexes supported by your version.
- **Search and clipboard.** The search tool accepts a relative folder. Otherwise it starts at the workspace root and stops after 20 matches. Copy writes the selected reply to the clipboard on click. Pasting attachments only handles files you paste into the composer.
- **Windows CLI.** Prefer a native executable. Batch launchers reject line breaks, quotes and shell metacharacters. If prompted, select the CLI’s `.exe` path.

If you sync notes with Git, ignore `.obsidian/plugins/multi-ai-sidebar/data.json`. Adding an ignore rule does not remove an already tracked file from history. Never include API keys, session logs, or complete configuration files in an issue.

Before upgrading, back up the plugin files and its private data together. Before downgrading, save your current work separately and restore the matching backup. Older versions can treat an unconfirmed prompt as ordinary history.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| A document in a reply won't open | Check that the file still exists in this vault. Include the folder when names repeat. In Markdown addresses, `%20` means a space. For a literal `%20` in a filename, use a wikilink or write `%2520`. PDF page numbers start at 1. For hover previews, check your **Page preview** settings and modifier. |
| CLI not found | Run it in a terminal, set its absolute executable path in Astronote, and restart Obsidian. |
| Model not found or HTTP 404 | Check the base URL and model ID. Try **Sync account models** or **Custom model ID**. |
| Missing local history | Refresh the conversation menu for the relevant provider. The list caches up to 40 recent local sessions for 30 seconds. |
| No image after region selection | Paste a screenshot and check that the model and connection support image input. |
| Could not save before sending | No request was sent. The paused queue stays in memory. Copy anything important before closing. Keep the sidebar open, check file locks, free space and write access, then choose **Resume** to send. |
| Delivery unconfirmed after restarting | Expand the notice and copy the text before closing. Check the provider history before sending again. Astronote excludes unconfirmed prompts from later API requests. Reattach any missing files. |
| Missing API key | Set the key and choose **Resume**. If you changed the endpoint, connection mode or CLI path, return the draft to the input box and send it again. |
| Could not save a reply | Copy the reply and keep the sidebar open. Once the file is writable, choose **Retry save**. This saves conversations and settings without calling the model or sending queued drafts. Wait for the warning to disappear before closing. |
| External file conflict | Compare the current file with the preview. If the error names an `.astronote-edit-…` directory beside it, preserve the `original` file there until you have compared both copies. |

### Recover an interrupted external edit

Astronote stages changes beside the external file. The filesystem must support hard links. A successful replacement sends the displaced file and its name record to the system trash. If a file is in use on Windows or the move fails, keep the protected folder named in the notice. If undoing a new file fails, Astronote attempts to restore the file and keeps the undo entry. Close other programs using the file and retry. If there is a conflict, inspect the retained original first. An editor writing through an older handle can update that backup. Check it before emptying the trash. Direct operations by other programs and vault edits use different paths.

If Windows locks a temporary link, close the program using the file and retry the intended edit or undo in the same session. Check the current contents first. When the system reports an error after the backup folder disappears, inspect the system trash before taking further action.

After an unexpected exit, stop all writers and back up both the working file and its `.astronote-edit-…` folder. From the repository root, run `node scripts/recover.cjs "<folder>"` to inspect the recorded name and status. Confirm the folder belongs to this edit. The command leaves files unchanged by default.

- Use `--restore` only if the target is absent and `hasOriginal` is true. It restores a copy and keeps the backup.
- When `canFinish` is true, `--finish` removes only a redundant link left by publication or rollback. Both names must identify the same file and be its only two links. It does not replace the target.
- If two different versions exist, compare them before deciding what to keep. Recovery never merges versions automatically.

## Development and license

Use Node.js 24 in the repository root. Edit modules under [src](src/), starting at [main.js](src/main.js). The build checks the manifest and syntax, bundles the CommonJS modules into `main.js` and assembles `styles.css` in [stylesheet order](src/styles/order.json). The check command compares both generated files with a fresh build in memory. Tests use fixtures and temporary files. No API keys or personal vault are needed.

```sh
npm ci
npm run build
node scripts/build.cjs --check
npm test
```

[Report a reproducible issue](https://github.com/Haota-Chou/astronote/issues) with your OS, Obsidian version, plugin version, connection type, and expected behavior.

Released under the [MIT license](LICENSE). Provider names and logos belong to their respective owners. Astronote is an independent project unaffiliated with Obsidian or any model provider.
