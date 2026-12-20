# Astral for Obsidian

简体中文 · [English](README.md)　｜　[下载 3.2.0](https://github.com/Haota-Chou/astral/releases/download/3.2.0/Astral-3.2.0.zip) · [更新说明](https://github.com/Haota-Chou/astral/releases/tag/3.2.0)

Astral 是运行在 **Obsidian 桌面端的轻量级 Agent Harness**。读到一句没看懂的话，选中它，点 **询问 AI**。如果答案散落在其他笔记里，可以让模型搜索工作区、对照原文，再由你确认要写入哪些修改。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/zh-dark.png">
  <img src="docs/images/zh-light.png" alt="左侧选中关于北天极和星轨的问题，右侧 Astral 用旋转的唱片解释，再准备追问曝光时间的影响。" width="100%">
</picture>

*用示例笔记和对话渲染的 Astral 侧栏。界面跟随 Obsidian 的浅色或深色主题。*

## Astral 怎么工作

- **接入模型 API 或 Ollama 时**，Astral 负责工具调用循环。支持工具调用的模型可以请求列目录、搜索、读取、写入或向你提问。Astral 按权限执行，再把工具结果交回模型。每轮对话最多发起 6 次模型请求。
- **接入本机 CLI 时**，Astral 把问题和选定的上下文交给 Codex、Claude、Antigravity 或 Kimi。具体任务和权限控制由 CLI 负责，侧栏展示执行进度，并支持恢复部分 CLI 的本机会话。

## 从一句话开始

- **读文献**　选中原文点「引用」，让它留在输入框，再补充自己的问题。遇到图表，用命令面板里的「框选区域截图并询问 AI」预览要发送的内容。
- **接着做项目**　从会话菜单找回本机的 Codex、Antigravity 或 Kimi 会话，按项目或时间浏览。发送前看一眼左下角的工作区，确认文件工具会在哪个目录运行。
- **整理笔记**　先用只读模式找出几篇笔记的分歧，再决定是否写入。回复下方可以复制或插入 Markdown。插入操作会替换编辑器当前选区，想保留原文时先把光标移到空行。

## 安装

适用于 **Obsidian 桌面版**。插件清单声明最低版本为 1.5.0，已在 Windows 11、Obsidian 1.15.1 上验证加载。macOS 和 Linux 尚未实机验证。

1. 下载 [Astral-3.2.0.zip](https://github.com/Haota-Chou/astral/releases/download/3.2.0/Astral-3.2.0.zip)，解压后把整个 `multi-ai-sidebar` 文件夹放入知识库的 `.obsidian/plugins/`。
2. 在「设置 → 第三方插件」刷新已安装列表并启用 **Astral**。如果列表里没有它，重启 Obsidian，再检查下面的目录层级。
3. 打开命令面板，搜索 **打开 Astral 指挥台**。点击侧栏左上角选择服务，右上角齿轮进入设置。

```text
你的知识库/
└── .obsidian/
    └── plugins/
        └── multi-ai-sidebar/
            ├── main.js
            ├── manifest.json
            └── styles.css
```

**界面语言**　默认跟随 Obsidian。中文环境使用简体中文，其他语言环境使用英文。也可以在「设置 → Astral → 界面语言」选择「简体中文」或「English」。等任务结束后，停用并重新启用 Astral，或重启 Obsidian。已有消息和笔记保留原文。

**从旧版升级**　先等当前任务结束并备份 `data.json`。停用插件，只覆盖上面三个文件，再启用。沿用 `multi-ai-sidebar` 这个目录名即可保留旧设置。请勿用 GitHub 自动生成的 Source code 压缩包覆盖插件目录。

## 选一条接入路径

只需配置一种服务。Astral 不附带模型、账户、订阅或 API 额度。云端服务可能要求登录或按量计费。

| 我想用 | 如何开始 |
| --- | --- |
| 本机已有的 Codex CLI | 在终端确认 `codex` 可以正常使用。选择 **Codex**。Windows 会尝试自动查找，找不到时在设置的「Codex 命令路径」填入可执行文件路径。 |
| 本机的 Ollama | 启动 Ollama 并准备一个本地模型。选择 **Ollama**，保留默认地址 `http://127.0.0.1:11434/v1`，点击输入框下方的模型名，选择「同步本机 Ollama 模型」并选中已下载的模型。默认本机连接可以留空密钥。 |
| 云端 API | 在设置里选择服务商，配置密钥和对应的 Base URL，再从模型菜单同步账号模型或输入确切的模型 ID。Claude、Gemini 和 Kimi 需先选好 API 或 CLI 模式。 |

<details>
<summary>查看 12 种接入选项与 CLI 续聊支持</summary>

| 服务 | 接入方式 | 从本机历史续聊 |
| --- | --- | --- |
| Codex | `codex` CLI | 支持 |
| Claude | Anthropic Messages API 或 `claude` CLI | 不导入 CLI 历史 |
| Gemini | 兼容 API 或 Antigravity 的 `agy` CLI | 支持 `agy` 历史 |
| Kimi | Moonshot API 或 `kimi` CLI | 支持 |
| DeepSeek、GLM、MiniMax、Qwen、豆包、Grok、OpenRouter | 各自的兼容 API | 使用插件会话 |
| Ollama | 本机兼容 API | 使用插件会话 |

不同模型对图片、工具调用、推理强度和快速模式的支持不同。内置列表只是预设，能用哪些模型取决于账号和服务端。CLI 会话识别依赖本机日志格式。

</details>

### 第一次提问

在一篇测试笔记里选中「为什么越靠近北天极，星轨就越短？」，点击 **询问 AI**，输入下面的问题。

> 用旋转的唱片打个比方。先解释哪一个量相同，再解释哪一个量不同。

检查回复是否区分了**转过的角度**和**走过的弧长**。再追问「如果曝光时间加倍呢？」。想把答案留在笔记里，先把光标放到合适的位置，再点 **插入笔记**。

| 操作 | 快捷方式 |
| --- | --- |
| 对选中文字提问 | 选区工具栏或 `Ctrl / Cmd + L` |
| 发送、换行 | `Enter`、`Shift + Enter` |
| 当前会话正在执行时追加任务 | `Enter` 加入队列 |
| 打断当前任务，立即发送新指令 | `Ctrl / Cmd + Enter` |

队列中的消息保留入队时的笔记、模型和工作区。切换笔记不会把新页面带进旧问题。停止任务不会撤销已经完成的文件操作。

## 谁能读写哪些内容

首次安装默认**只读**，并关闭「附带当前笔记」。升级时保留原设置。右下角可以切换模式。

| 模式 | API | 本机 CLI |
| --- | --- | --- |
| 纯聊天 | 关闭工作区文件工具和自动附带笔记，仍会发送手动添加的内容 | 不启动 CLI |
| 只读 / 计划模式 | 允许列出、检索和读取文件 | Codex 使用只读沙箱，其他 CLI 请求原生计划模式 |
| 写前确认 / 本轮确认 | 每个写入请求单独预览并确认 | 启动前确认一次，授权覆盖整轮，可能执行命令 |
| 工作区读写 | 允许自动写入选定目录 | 使用对应 CLI 的编辑模式，实际边界由 CLI 控制 |
| 完全访问 | 仍使用 Astral 提供的工作区工具 | 可能放宽沙箱或跳过审批，仅用于可信项目 |

> **只读仍然允许读取文件。** 如果只想解释一段文字，选择 API 的「纯聊天」并手动引用。CLI 的计划模式不能当作系统级隔离。首次试用写入功能时，建议使用单独的测试目录。

### 数据流和隐私

- **发往哪里**　对话和模型列表请求发往所选服务的地址，或交给本机 CLI 处理。本机 CLI 也可能连接云端。API 对话会附带最近最多 14 条消息。非纯聊天模式还会提供工作区路径，模型调用工具时可能收到文件内容或搜索结果。
- **附带什么**　开启「附带当前笔记」会加入文件路径与前 6,000 个字符。手动引用保留最多 6,000 个字符。文本附件限 512 KiB，最多取 16,000 个字符。图片附件限 10 MiB。截图失败时会尝试提取框内文字，发送前请检查附件。
- **本机保存什么**　插件目录的 `data.json` 含设置、工作区路径和会话，可能包括引用、工具参数和小图。支持 [Obsidian 密钥管理](https://docs.obsidian.md/plugins/guides/secret-storage) 时可以选择已保存的密钥。旧明文值不会自动迁移，选定有效密钥后插件才会移除旧值。旧版宿主仍可能明文保存密钥。
- **知识库之外**　为了发现模型和恢复会话，插件会读取用户目录下的 `.codex`、`.gemini` 和 `.kimi-code` 等相关配置或日志，还可以访问你选择的外部工作区。CLI 图片和部分输出会经过系统临时目录。

使用 Git 同步笔记时，请忽略 `.obsidian/plugins/multi-ai-sidebar/data.json`。如果文件已被跟踪，新增忽略规则不会清除旧提交。提交问题时请勿附上密钥、会话日志或完整配置。

## 排查问题

| 现象 | 先检查这里 |
| --- | --- |
| 找不到 CLI | 确认终端能运行。在 Astral 设置中填写绝对路径，重启 Obsidian。 |
| 模型不存在或返回 404 | 核对服务地址和模型 ID，使用「同步账号模型列表」或「自定义模型 ID」。 |
| 历史会话没有出现 | 在对应服务的会话菜单点刷新。列表缓存 30 秒，最多列出 40 条近期本机会话。 |
| 框选没有得到图片 | 尝试粘贴截图，确认当前模型及接入方式支持图片。 |

## 开发与许可

源码就是可加载的 JavaScript，无需打包。使用 Node.js 24 在仓库根目录运行以下检查，测试不需要账号、密钥或真实知识库。

```sh
node --check main.js
node --test tests/astral.test.cjs
```

欢迎通过 [Issues](https://github.com/Haota-Chou/astral/issues) 提供可复现的示例，注明系统、Obsidian 版本、插件版本、接入方式及预期行为。

Astral 按 [MIT 许可证](LICENSE) 发布。服务名称和标识归各自权利人所有。本项目独立开发，与 Obsidian 和各模型服务商无隶属关系。
