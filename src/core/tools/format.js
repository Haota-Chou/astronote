"use strict";

const { tr } = require("../../i18n/index.js");

function formatAgyToolLabel(toolName) {
  const map = {
    read_file: tr("Read file", "读取文件"),
    edit_file: tr("Edit file", "修改文件"),
    write_file: tr("Write file", "写入文件"),
    run_command: tr("Run command", "执行命令"),
    search_web: tr("Search the web", "网页检索"),
    ask_question: tr("Ask a question", "交互选项卡片"),
    update_steps: tr("Update plan", "更新步骤"),
    update_focus: tr("Update status", "更新状态"),
    invoke_subagent: tr("Call subagent", "调用子智能体"),
    call_mcp_tool: tr("Call MCP tool", "调用 MCP 工具")
  };
  return map[toolName] || String(toolName || tr("Tool", "工具"));
}

function formatWorkspaceToolLabel(name) {
  const map = {
    list_files: tr("List folder", "浏览目录"),
    read_range: tr("Read file", "读取文件"),
    read_file: tr("Read file", "读取文件"),
    write_file: tr("Write file", "写入文件"),
    search_notes: tr("Search workspace", "检索工作空间"),
    search_files: tr("Search workspace", "检索工作空间"),
    ask_user_question: tr("Ask user", "向用户确认")
  };
  return map[name] || formatAgyToolLabel(name);
}

function inferLiveStepKind(raw) {
  const s = String(raw || "").toLowerCase();
  if (!s) return "tool";
  if (/command|bash|shell|exec|terminal|cli/.test(s)) return "command";
  if (/write|edit|patch|file_change|update/.test(s)) return "file";
  if (/read|view|list_files|open/.test(s)) return "read";
  if (/search|grep|find|web|fetch|browse/.test(s)) return "search";
  if (/think|reason/.test(s)) return "think";
  if (/question|ask/.test(s)) return "question";
  if (/plan|step|focus|init|round/.test(s)) return "plan";
  return "tool";
}

function getLiveStepKindIcon(kind) {
  const map = {
    command: "terminal",
    file: "edit-3",
    read: "file-text",
    search: "search",
    think: "brain",
    question: "sparkles",
    plan: "sparkles",
    tool: "wrench"
  };
  return map[kind] || "wrench";
}

function formatToolArgsPreview(args) {
  if (args == null) return "";
  if (typeof args === "string") {
    const clean = args.replace(/\s+/g, " ").trim();
    return clean.length > 96 ? `${clean.slice(0, 93)}...` : clean;
  }
  if (typeof args !== "object") return String(args);
  const picked = args.path || args.file_path || args.folder || args.query || args.command || args.question;
  if (picked) {
    const clean = String(picked).replace(/\s+/g, " ").trim();
    return clean.length > 96 ? `${clean.slice(0, 93)}...` : clean;
  }
  try {
    const raw = JSON.stringify(args).replace(/\s+/g, " ").trim();
    if (!raw || raw === "{}") return "";
    return raw.length > 96 ? `${raw.slice(0, 93)}...` : raw;
  } catch (_) {
    return "";
  }
}

function formatToolResultPreview(result) {
  if (result == null) return "";
  if (typeof result === "string") {
    const clean = result.replace(/\s+/g, " ").trim();
    return clean.length > 100 ? `${clean.slice(0, 97)}...` : clean;
  }
  if (typeof result !== "object") return String(result);
  if (result.error) {
    const clean = String(result.error).replace(/\s+/g, " ").trim();
    return tr("Error: {0}", "错误: {0}", clean.length > 90 ? `${clean.slice(0, 87)}...` : clean);
  }
  if (Array.isArray(result.entries)) {
    return tr("Items: {0}", "共 {0} 项", result.entries.length);
  }
  if (result.status && result.path) {
    return `${result.status}: ${result.path}`;
  }
  if (typeof result.content === "string") {
    return tr("Characters read: {0}", "读取 {0} 字符", result.content.length);
  }
  try {
    const raw = JSON.stringify(result).replace(/\s+/g, " ").trim();
    if (!raw || raw === "{}") return "";
    return raw.length > 100 ? `${raw.slice(0, 97)}...` : raw;
  } catch (_) {
    return "";
  }
}

function extractCodexFileChangeSummary(item) {
  if (!item || typeof item !== "object") return tr("Update workspace files", "更新工作区文件");
  const paths = [];
  if (Array.isArray(item.changes)) {
    for (const c of item.changes) {
      if (typeof c === "string" && c.trim()) {
        paths.push(c.trim());
      } else if (c && typeof c === "object") {
        const p = c.path || c.file_path || c.target_path;
        if (p) paths.push(String(p));
      }
    }
  }
  if (paths.length === 0) {
    const direct = item.path || item.file_path;
    if (direct) paths.push(String(direct));
  }
  if (paths.length === 0) return tr("Update workspace files", "更新工作区文件");
  if (paths.length <= 2) return paths.join(", ");
  return tr("{0} and others ({1} files)", "{0} 等 {1} 个文件", paths.slice(0, 2).join(", "), paths.length);
}

module.exports = {
  extractCodexFileChangeSummary,
  formatAgyToolLabel,
  formatToolArgsPreview,
  formatToolResultPreview,
  formatWorkspaceToolLabel,
  getLiveStepKindIcon,
  inferLiveStepKind,
};
