"use strict";

const { actionTools, callActionTool } = require("./action-channel.js");
const { browserTool } = require("./web-browse.js");
const { MAX_TOOL_ROUNDS } = require("../constants.js");
const { tr } = require("../i18n/index.js");
const { PERMISSION_MODES } = require("./models/vendors.js");

const WORKSPACE_TOOLS_DEF = [
  {
    type: "function",
    function: {
      name: "list_files",
      get description() { return tr("List files and subdirectories in a workspace folder. Defaults to the workspace root.", "列出当前工作空间指定目录下的文件与子目录（默认列出根目录）"); },
      parameters: {
        type: "object",
        properties: {
          folder: { type: "string", get description() { return tr("Relative directory path. Use an empty string for the workspace root.", "工作空间内相对目录路径，空字符串表示根目录"); } }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_file",
      get description() { return tr("Read the contents of a Markdown or text file in the workspace.", "读取当前工作空间中指定 Markdown 或文本文件的内容"); },
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", get description() { return tr("Relative file path, e.g. Home.md", "工作空间内相对文件路径，如 主页.md"); } }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "search_files",
      get description() { return tr("Search paths and contents of Markdown and text files in this workspace.", "按关键词搜索当前工作空间中的所有文本/Markdown 文件路径与内容"); },
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", get description() { return tr("Search term", "搜索关键词"); } },
          folder: { type: "string", get description() { return tr("Optional relative folder to narrow the search.", "限定搜索范围的相对目录（可选）。"); } }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "write_file",
      get description() { return tr("Create or update a workspace file outside configuration and Git folders.", "在工作空间中创建或更新文件，配置目录和 Git 目录除外。"); },
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", get description() { return tr("Relative path, e.g. Projects/New note.md", "目标相对路径，如 30-知识库/新笔记.md"); } },
          content: { type: "string", get description() { return tr("Complete file contents", "完整文件内容"); } }
        },
        required: ["path", "content"]
      }
    }
  }
];

const ASK_USER_QUESTION_TOOL = {
  type: "function",
  function: {
    name: "ask_user_question",
    get description() { return tr("Ask the user to choose between options when a decision, preference, or more information is needed.", "当存在方案分支、偏好取舍或信息不足时，向用户展示可点击的交互式选项卡片获取回答。"); },
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", get description() { return tr("Question for the user", "要向用户确认的问题"); } },
        multi_select: { type: "boolean", get description() { return tr("Allow multiple selections. Defaults to false.", "是否允许多选，默认 false"); } },
        options: {
          type: "array",
          get description() { return tr("Two to six selectable options", "2 到 6 个可点击候选项"); },
          items: {
            type: "object",
            properties: {
              label: { type: "string", get description() { return tr("Short option label", "选项短标题"); } },
              description: { type: "string", get description() { return tr("Optional details", "补充说明（可选）"); } }
            },
            required: ["label"]
          }
        }
      },
      required: ["question", "options"]
    }
  }
};

function getToolsForPermissionMode(permissionMode) {
  if (permissionMode === "chat-only" || !PERMISSION_MODES.some((p) => p.value === permissionMode)) return [];
  if (permissionMode === "read-only") {
    return WORKSPACE_TOOLS_DEF.filter((t) => t.function.name !== "write_file");
  }
  return WORKSPACE_TOOLS_DEF;
}

function workspaceHint(mode,workspacePath,browser) {
  if (mode === "chat-only") return "";
  if (browser?.enhanced && browser.vaultTool) {
    return tr("Use paths relative to the current Obsidian vault.","请使用相对于当前 Obsidian 库的路径。");
  }
  return tr("Selected workspace: {0}", "当前选定的工作空间目录：{0}", workspacePath);
}

function getAgentToolsForPermissionMode(permissionMode, browser = null) {
  const tools = [...getToolsForPermissionMode(permissionMode), ASK_USER_QUESTION_TOOL];
  for (const tool of actionTools(browser)) {
    if (tool.name === "obsidian_vault" && permissionMode === "chat-only") continue;
    if (tool.name === "obsidian_vault") {
      const index = tools.findIndex(t => t.function.name === "read_file");
      if (index >= 0) {
        // Keep the original schema immutable for non-vault or unapproved turns.
        const { page, offset } = tool.inputSchema.properties;
        const { parameters } = tools[index].function;
        tools[index] = {type:"function",function:{name:"read_file",
          description:"Read a note or PDF, DOCX, PPTX, XLSX or CSV. Set page for a requested page, slide or sheet. Supports [[links]].",
          parameters:{...parameters,properties:{...parameters.properties,page,offset,query:{type:"string",description:"Find the first matching text."}}}
        }};
      }
    }
    tools.push({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
    });
  }
  return tools;
}

// Only actual browser use earns three more navigation steps and a final
// answer round. Workspace / file tools keep their original limit.
function roundTools(tools, round, browser) {
  if (round < MAX_TOOL_ROUNDS) return tools;
  if (browser?.enhanced && browser.engaged) {
    if (round > 32) return null;
    const allowed = new Set(actionTools(browser).map(t => t.name));
    return round === 32 ? [] : tools.filter(t => allowed.has(t.function?.name || t.name));
  }
  if (!browser?.auto || !browser.engaged || round > MAX_TOOL_ROUNDS + 3) return null;
  if (round === MAX_TOOL_ROUNDS + 3) return [];
  return tools.filter(t => (t.function?.name || t.name) === browserTool.name);
}

module.exports = { workspaceHint, callActionTool, getAgentToolsForPermissionMode, getToolsForPermissionMode, roundTools };
