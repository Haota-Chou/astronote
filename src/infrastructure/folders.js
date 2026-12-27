"use strict";

const fs = require("fs");
const { tr } = require("../i18n/index.js");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

function listLocalDrives() {
  if (process.platform !== "win32") return ["/"];
  const drives = [];
  for (let code = 67; code <= 90; code++) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(root)) drives.push(root);
    } catch (_) { /* Skip inaccessible drives. */ }
  }
  return drives.length > 0 ? drives : ["C:\\"];
}

async function pickFolderViaElectron(defaultPath) {
  try {
    let dialog = null;
    try {
      const electron = require("electron");
      dialog = (electron && electron.remote && electron.remote.dialog) || (electron && electron.dialog);
    } catch (_) { /* Try the host dialog bridge below. */ }
    if (!dialog && typeof window !== "undefined" && window.electron && window.electron.remote) {
      dialog = window.electron.remote.dialog;
    }
    if (!dialog || typeof dialog.showOpenDialog !== "function") {
      return { supported: false, path: "" };
    }
    const res = await dialog.showOpenDialog({
      title: tr("Choose a workspace folder", "选择工作空间文件夹"),
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : os.homedir(),
      properties: ["openDirectory"]
    });
    if (res && !res.canceled && Array.isArray(res.filePaths) && res.filePaths[0]) {
      return { supported: true, path: res.filePaths[0] };
    }
    return { supported: true, path: "" };
  } catch (_) {
    return { supported: false, path: "" };
  }
}

function pickFolderViaWindowsDialog(defaultPath) {
  if (process.platform !== "win32") return Promise.resolve("");
  return new Promise((resolve) => {
    const start = defaultPath && fs.existsSync(defaultPath) ? String(defaultPath) : os.homedir();
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog;",
      tr("$dlg.Description = 'Choose a workspace folder';", "$dlg.Description = '选择工作空间文件夹';"),
      "$dlg.UseDescriptionForTitle = $true;",
      "$dlg.SelectedPath = $env:ASTRONOTE_FOLDER;",
      "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }"
    ].join(" ");
    const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(powershell, ["-NoProfile", "-STA", "-Command", psScript], {
      env: { ...process.env, ASTRONOTE_FOLDER: start }, shell: false, windowsHide: true
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
    });
    child.on("close", () => resolve(out.trim()));
    child.on("error", () => resolve(""));
  });
}

module.exports = { listLocalDrives, pickFolderViaElectron, pickFolderViaWindowsDialog };
