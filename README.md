# <img src="docs/images/astral.svg" width="36" height="36" alt=""> Astronote

English · [简体中文](README.zh-CN.md) · [**Add to Obsidian**](https://community.obsidian.md/plugins/multi-ai-sidebar) · [Manual install](https://github.com/Haota-Chou/astronote/releases/latest) · [**Sponsor via Afdian**](https://ifdian.net/a/apocalypse303)

**Work on your notes in Obsidian desktop with local AI agents, hosted models or Ollama.**

Astronote brings your command-line sessions and model conversations into the sidebar. Pick up a discussion you started in the terminal, check it against your notes, then save selected exchanges as Markdown with links back to the sources. Choose any one of these connections to get started.

- **Local agents** — Use an existing Codex, Claude Code, Antigravity or Kimi CLI installation.
- **Model APIs** — Connect Claude, Gemini, DeepSeek, Qwen, OpenRouter or another supported provider. Models with tool support can search, read and edit files within the permissions you grant.
- **Local models** — Connect to Ollama and choose a model you have downloaded.

**Try it in 3.7** · [Check the source of a reply](#check-a-reference-without-leaving-the-chat), [ask about a page or video in Web viewer](#ask-about-a-page-in-obsidian), or leave a task running while you start a new chat.

## Pick up a project in the session library

Suppose you analyzed two field trials with Codex. A few days later, while writing the report, you need to check which samples were excluded. Open the **Session library**, find the project and resume the original conversation with its context intact.

The library opens inside the Astronote sidebar. Start typing immediately or continue working in your note. Press `Esc` or click the space around the panel inside the sidebar to close it. You can reopen it during the transition. Astronote skips these animations when your system requests reduced motion.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-sessions-dark.png">
  <img src="docs/images/en-sessions-light.png" alt="Four sample conversations with Codex, DeepSeek, Ollama and Kimi grouped under Field trials and Literature review." width="420">
</picture>

*Sample sessions in the Tufte theme. Use the folder button to group them by project and the star to mark favorites. Each conversation keeps its own context.*

- **Find and resume a session.** Combine keywords from project paths, providers, titles and saved messages. Sessions you have yet to import are searchable by metadata only. Astronote asks before switching workspaces or entering CLI mode. Opening a session sends no prompt.
- **Work in parallel.** Several sessions can run at once. Press `Enter` during a task to queue a follow-up in the same session. The message keeps the note context, model and workspace you selected, even if you switch notes.
- **Long tasks.** When available, choose **Background** to start a new chat. Keep the sidebar open. API runs pause after the current request or tool finishes. Pausing a supported CLI stops the process and saves a checkpoint. **Resume read-only** starts a new request without replaying approvals or resending attachments. Reattach any material you still need.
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

- **Model API or Ollama.** Astronote checks permissions before running file tools. A model can ask a question, present one or many options or accept a written response. The API loop allows up to 128 rounds within the available context, time and tool budgets.
- **Local CLI.** Astronote passes the prompt and selected context to the CLI and displays its progress. The CLI uses its own permissions and may contact a cloud service.
- **Sources.** Links reflect manual quotes, the attached active note and successful API file tool results. Use them to verify claims against the original material. External files open as previews in the matching workspace.
- **Obsidian window.** To check the layout of a rendered note, enable **Settings → Astronote → Obsidian window**. This allows masked screenshots and operations on tabs and splits. File permissions still apply. Automatic browsing and CLI permissions are separate.

## Cost and support

Astronote is free and open source under the [MIT license](LICENSE). You do not need an Astronote account. All features are available without a donation. You can use a local model through Ollama. Other providers may require an account, an API key or a paid plan.

If Astronote has been useful, [buy me a coffee on Afdian](https://ifdian.net/a/apocalypse303).

You can also [report a problem](https://github.com/Haota-Chou/astronote/issues) with a minimal example or help review a translation. Please remove personal notes, prompts and credentials from examples.

## Install or update

Astronote runs on **Obsidian desktop**. Tested on Windows 11 with Obsidian 1.15.1 and 1.16.2. The minimum declared version (1.5.0), macOS and Linux have not been tested on hardware.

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

If an update seems to have had no effect, click the usage indicator above the composer. In **Context and sources → Runtime → Update check**, compare the loaded build with the installed version and check for unsaved work.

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

<details>
<summary>What changes when the exposure doubles? Follow the example in 3.7</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/3.7/en-ask-dark.png">
  <img src="docs/images/3.7/en-ask.png" alt="The question about the longer star trail is selected in the note. Ask AI and Quote appear beside it." width="100%">
</picture>

The gold ticks mark the same star. [Check the two angles in the PDF](docs/images/3.7/en-pdf.png), [review the revised caption](docs/images/3.7/en-review.png), then [save a research note](docs/images/3.7/en-save.png). [Find the session again](docs/images/3.7/en-sessions.png) before your next outing.

*Sample observations and prepared replies. The selection is shown in the Tufte theme.*

</details>

### Check a reference without leaving the chat

Follow `[[Note#Section]]` or `[Diagram](Report.pdf#page=2)` in a reply to open the relevant heading or page. Use `Ctrl`-click (`Cmd`-click on macOS) or middle-click for a new tab. For a quick look at a note, enable Obsidian’s **Page preview** core plugin and hover using your usual modifier. Right-click to open a document side by side or copy an internal link in your vault’s link format.

- Relative links use the note quoted or automatically included in that turn. If names overlap, the vault’s link format helps distinguish them. To name a file next to the cited note explicitly, use `[[./Appendix/Checks]]`.
- The sources below a reply reflect material attached or retrieved for the turn. Check links written by the model against the original. Scroll up while a reply streams, then jump to the bottom to follow new text again.
- Document links open existing notes, PDFs, canvases and supported images in this vault. Local absolute paths and `file:///` links must point inside the vault. Plain text stays plain text. A missing link never creates a note.
- Each chat keeps its unsent text and attachments while you switch chats in the same sidebar. Save important drafts before closing the view, reloading the plugin or restarting. In session search, use the arrow keys to move, `Enter` to open and `Esc` to leave.

**Before you send.** Click the usage indicator to see what will accompany the question. **Skip context once** keeps the attachments you selected. Your chat history returns on the following turn. Expand **Last message** to check the previous turn’s recorded sources.

**Find a passage in a long chat** The quick menu filters titles and folders. If nothing matches, choose **Search saved messages in the library** to carry your query into saved messages. Open an excerpt to jump to the passage. Use the arrows to move between matches and **Results** to return to the list.

**Catch up** New replies keep your place while you read earlier messages. A dot on the ↓ above the composer marks a new reply. Press it to catch up without losing your draft. Your reading position survives a chat switch in the same sidebar until reload. Earlier replies use compact icon buttons. A check mark confirms a successful copy.

**Reply from a list** When a choice offers to fill the composer, picking a different option replaces just the unedited text from the same question. Existing drafts stay in place. Choose again on past answers to prepare a new message. This cannot authorize an operation. A plain list after a question can also offer replies. Rich Markdown and links keep their original behavior.

**Answer a question** Focus an option and navigate with the arrow keys, Home or End. A standalone single choice submits immediately when indicated. Confirm grouped questions and multiple choices when ready. You can switch chats and return to your unfinished answer. Review any separate approval request before allowing a change.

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

Enable [Web viewer](https://help.obsidian.md/plugins/web-viewer) in the desktop core plugins. Use the same window as the sidebar. Choose how much access to give the model.

**Automatic browsing.** Open the gear in the sidebar and enable **Automatic web browsing** once. It starts off and remembers your choice. Ask it to compare two sources or find a site by name, even with no web tab open. Pause or resume in this chat with **Auto browse** or the attachment menu. Switch it off in settings to revoke access.

**Web · No page text** means the browser only found links or previews, or could not retrieve the page text in this turn. Expand the activity row to see the steps. Ask it to open the original and verify the details before citing them.

Compare open web tabs, check several results from the same search, locate a phrase in a long article, follow external references, expand details or switch between content tabs. You can also read a course chapter by chapter. Results depend on the text, links and standard controls the site exposes.

The model can find matching tabs, bookmarks, links in the current note and links on a page. It can search Bing, choose a result or visit a public HTTPS address. Searches go to Bing. Sites use your Web viewer session. Matching titles, snippets and readable text can reach the model. Chat-only mode excludes vault tools. Opening a page alone does not send its body.

Compatible APIs get native tools. Codex prefers the local app server for questions and tool events. Claude Code uses a temporary MCP connection. Tool permissions are checked each turn. New Antigravity and Kimi CLI chats prefer ACP from the first text message and use the same session for supported images, audio and tools. Legacy conversations keep their protocol. Check the model notice if your saved option is missing from the server list. Actual availability depends on the installed client, model, authentication and local policies. A legacy text bridge is available for some older clients. Keep secrets out of prompts and searches. Stopping cannot recall sent data.

Each sidebar can keep one idle native client for up to five minutes. Matching conversations, workspaces, models and grants can reuse it. An unchanged automatic note already delivered to the same warm session can be omitted. Explicit references still go through. Stop, view closure, policy changes and some attachments require a new connection. A reconnect can resume a thread. History, cache usage and billing depend on the provider. Hover over usage below a reply to see whether the client started, resumed or reused a process.

When a native client shares a plan, expand the activity row to see the current checklist. Without a plan, tool progress works as usual. The plugin respects the local plan tool setting and sends no extra model prompt for the checklist. [Native components and licenses](THIRD_PARTY_NOTICES.md)

**Web and vault actions.** Choose **Web and vault actions** from the permission menu at the bottom right of the sidebar. Review the scope and choose **Enable**. The same option is available in settings. It starts off. Enabling it also enables automatic browsing and preserves file permissions. Pause both tools in the attachment menu for this chat. Disabling the extra tools leaves automatic browsing available. Turning off automatic browsing disables both.

- Ask for a specific title, selection, control or link. The model chooses what to read and can ask follow-up questions. Wording and manual quotes do not change permissions. Pause browsing or explicitly exclude web access for this message before sending if you want to limit the tools.
- Continue editing another note while a task reads the original tab. The default page stays bound to its viewer. Unnamed vault reads use the note captured for the turn. Closing a viewer ends access to that page. Interactions that depend on the visible screen need the target in front again.
- On first use of a local service, HTTP address or nonstandard port, check the exact origin and approve it for this turn. Local tools may expose private data. Review every submitted form, including site search forms. Never rely on a label to judge site behavior.
- Ask for a comparison of page 2 and the second worksheet of an annual report, or filter a table by year and append the differences to the current note. The model can inspect standard controls, expand sections, search a site and read direct PDF, DOCX, PPTX, XLSX and CSV links up to 24 MiB. Visual models can also request the visible web tab or a single PDF page as an image. Some embedded frames, custom controls, redirects and protected links are unavailable.
- With this vault as the active workspace, the model can also inspect open files, editor selections, aliases, tags, headings, outgoing links and backlinks. It can open notes and PDFs. Write access enables Markdown creation, appending and exact replacements with the existing edit history. Read-only mode excludes note edits, trash and commands. Chat-only mode excludes vault tools.
- To read or open specific material, try [[Project#Results]], [[Log#^ex1]] or [[Report.pdf#page=2|Table]]. A section includes its subsections. Repeated headings or conflicting page numbers require clarification. Edits still use the actual vault path.
- If a compatible API explicitly rejects its first set of tool images as unsupported, the plugin keeps the extracted text and completed actions and retries once without the tool images. If a clip is included, the approval prompt explains whether the retry may resend it. The plugin keeps images you attach yourself. Scans without text still require an image-capable model.
- Review the target of a submission, outbound action, move to local trash or command above the composer. Approve once, press Esc or choose **Cancel**. Requests expire after 90 seconds. Sites define their own control behavior and may receive queries and filters. Use trusted sites, keep sensitive data out of prompts and review existing form contents. Commands run through their owning plugins. CLI processes have separate permissions.
- To share one file, use **+** or drop a file from the desktop. This works with automatic tools off. PDF, DOCX, PPTX and XLSX attachments include up to 16,000 characters or 48 pages, whichever comes first. Longer files carry an **Excerpt** label. A single scanned PDF page appears as an image preview. Remove it before sending if needed.

**Interacting with pages and videos.** With **Web and vault actions** enabled, try “Expand the outline, open the next chapter and read the objectives” or “Fill in this draft and leave it unsubmitted”. Each batch supports up to 16 steps and stops on a stale target. Work on trusted sites since typing can trigger autosave. While DevTools occupies the debugger, basic input remains available but cross-origin reads and request checks can be limited.

- Keep the player visible. Ask for chapters, subtitles and time-stamped slides after minute four. The player samples up to 20 positions per call, filters near-duplicates and tries to restore playback. Live captions may show only the current sentence. Verification challenges, protected media and some custom players prevent automatic access.
- To analyze speech, specify an interval. Clips cover up to 90 seconds each and can continue in segments. Check the times and destination before approving. Charges may apply. Audio-capable channels receive the clip directly. For other models, use **Configure media** in plugin settings to set up a compatible transcription service. Astronote explains when neither route is available.
- Optionally enter absolute paths to trusted yt-dlp, ffmpeg and ffprobe programs. Empty fields use PATH and common platform install locations. Click usage above the composer and expand **Audio and video** in the runtime panel to check discovery. Running the programs requires approval. The built-in player works without these tools, though some streams require real-time capture.
- In automatic mode, unavailable tools, sign-in requirements from the extractor, timeouts and size limits can fall back to the same authorized visible player. Explicit local mode reports its failure. Refusal, stop, changed targets, verification challenges and protected media remain hard stops.
- The player checks loaded tracks and public caption descriptors. Page through long timelines. Some sites withhold captions or require credentials. A timed sample may briefly hide the native progress bar of a single unattended player.
- Public downloads and transcription requests use isolated sessions and preserve system proxy selection and certificate checks. They do not reuse the viewer's login cookies. Proxy sign-in, hostname-only tunnels and remote-only DNS can prevent a connection.

The following manual options also work with automatic browsing off.

**Connect one tab.** Choose **Connect tab**, check the site and select **Allow browsing**. Ask about the page or request the next chapter. The activity row lists visited pages. Use × on the connection to disconnect. Changing chat, provider, site or closing the original tab ends the connection. Switching to a note keeps the original tab connected.

- The manual grant lasts for this chat and viewer until disconnected or restarted. Page text, titles and links can reach the selected model through tool calls. Stop interrupts the task. It cannot undo navigation or erase data sent to a provider. Local records can include page titles.
- In one turn the manual reader allows 16 calls and 48,000 text characters. Automatic browsing allows 128 reader calls, 192 operations and 768,000 characters. Enhanced actions share a larger budget with other tools. The model or client may finish earlier. Long reads can require several calls.
- A manual connection is limited to that site. It cannot visit arbitrary URLs. Neither manual nor basic automatic browsing enables form operations. Enhanced tools do not offer arbitrary scripts or automatic login. Only give access to sites you trust. CLI processes may have their own file and command permissions.
- If the site requires verification, complete it in Web viewer yourself and ask again. Keep verification codes out of the chat. If a page changes during a read, edit any unsent draft in the paused queue before retrying.

**Ask about a passage.** Select text in a note, a PDF with a text layer or a chat reply. Choose **Ask AI**, type a question and press Enter. Escape cancels. Your sidebar draft and its attachments stay in place. Choose **Quote** to add the passage to that draft. This works in both note views and in detached note windows.

In the main window's foreground Web Viewer, **Ask AI** and **Quote** read just the selected passage, up to 6,000 characters, after you click. Reselect the passage if the page or selection changes. This shortcut excludes login pages, private fields and nested frames. Web excerpts are external material. Quoting leaves browsing permissions unchanged.

**Quote once.** Select text, then choose **Quote current page**. With no selection, the plugin extracts readable page text. Check the attachment and use × to remove it. A manual quote includes up to 6,000 characters and is saved in the conversation. Pause automatic tools first to share only the excerpt.

<details>
<summary>See the page and the unsent question side by side</summary>

<img src="docs/images/3.7/en-web.png" alt="The night shoot plan is open in Web viewer. A quote from the page is attached to an unsent question about the two time windows." width="100%">

*Example page. Open the attachment to check the times before sending.*

</details>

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
| Steer a compatible live Codex turn with plain text. Context or attachment changes can require interruption and a new turn | `Ctrl / Cmd + Enter` |
| Move between choices | With an option focused, `↑` / `↓` move, and `Home` / `End` go to the ends. Moving does not submit a choice |

The picker searches metadata. It reads the file only after you confirm. A section includes its heading and nested subsections up to the next heading of the same or higher level. The chip shows when a quote is limited to the first 6,000 characters of the selected range. Choosing a section of the active note skips automatic inclusion of that same file for this message. Your preference stays in place.

Click an attachment to check the source or use its × to remove it. The × on the automatic note chip turns off automatic attachment. You can turn it back on in the paperclip menu. The suggested questions in a new chat fill in an editable draft.

Queued messages keep the note, model, and workspace selected when you queued them. Switching notes won't attach the new page to a waiting message. Stopping a run does not undo a completed file operation.

## File permissions

New installations start in **read-only mode** with automatic note attachment off. Upgrades retain previous settings. The permission selector is at the bottom right.

| Mode | API | Local CLI |
| --- | --- | --- |
| Chat only | No workspace tools or automatic note context. Manual attachments still go to the provider. | Refuses to start |
| Read only / Plan mode | List, search, and read files | Codex uses its read-only sandbox. Other CLIs are asked to use native plan mode. |
| Ask to write | Review proposed writes individually | Native read-only or plan mode. Review writes requested through Astronote individually. |
| Workspace write | Allow writes in the selected directory | Use the CLI’s editing mode. The CLI enforces its own boundaries. |
| Full access | Still uses Astronote’s workspace tools | May relax sandboxing or skip approval. Use only in trusted projects. |

> **Read-only still allows file access.** To discuss just one paragraph, choose API chat-only mode and quote it manually. CLI plan mode is not OS-level isolation. Test write permissions in a disposable folder first.

### What leaves your machine

- **Requests.** Prompts go to the configured service or CLI. A local CLI can still contact a cloud service. API history fits the model context, with priority for the initial goal and recent exchanges. Outside chat-only mode, tools may receive the workspace path, file contents or search results. Use the explicit one-turn exclusion to start without prior context.
- **Attachments.** When enabled, the active note includes its path and up to 48,000 characters, even when you ask about the web. Check the cutoff and use range reads for longer notes. Manual quotes include up to 6,000 characters. Text attachments are limited to 512 KiB and 16,000 characters. Image files are limited to 10 MiB. Check all attachments before sending.
- **Study tracking.** Course and material tracking starts off. Enable it for study plans, coverage, citation checks and review tools. You can turn it off again without deleting your previous records.
- **Reading progress.** With tracking on, open **Context and sources → Sources** to distinguish an opened document from one you have read. Use **Tasks** to plan a review. Switching tracking off stops tasks that use it and keeps existing records.
- **Local state.** The plugin’s `data.json` contains settings, workspace paths, favorites, source locations and conversations. It may contain excerpts, tool arguments, and small images. Where supported, select a key from [Obsidian SecretStorage](https://docs.obsidian.md/plugins/guides/secret-storage). Legacy keys stay in place until you select a valid secret. Older versions of Obsidian may store keys in plain text.
- **Draft recovery.** On systems with secure storage, **Privacy and scope → Recover unsent drafts** saves encrypted drafts and attachments under `.astronote-private` in the local Obsidian profile, separate from the vault. Recovered queued messages open for editing and are never sent automatically.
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
| A web result has a title but no text | Expand **Web · No page text**. Check whether the original opened and returned readable text. For a passage you can see, select it in Web viewer and choose **Quote**. |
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

See [third-party licenses and notices](THIRD_PARTY_NOTICES.md) for the Codex and Antigravity SDK adaptations and provider icons. The installed `main.js` also includes the project license and these notices.
