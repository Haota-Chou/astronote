"use strict";

const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");
const { resolveCodexBinary } = require("./launch.js");

const features=["browser_use","browser_use_external","browser_use_full_cdp_access","computer_use","in_app_browser","browser_annotation_api","in_app_local_automation"];
// No arbitrary configured executable, shell wrapper or workspace file is
// executed by a diagnostic. Version stamps come from the selected npm package.
function installedCli(configured) {
  const file=resolveCodexBinary(configured);
  const out={entry:path.basename(file)==="codex.exe"?"codex.exe":file==="codex"?"codex":"custom"};
  if(process.platform!=="win32" || !process.env.APPDATA || !path.isAbsolute(file) || !["x64","arm64"].includes(process.arch))return out;
  const base=path.join(process.env.APPDATA,"npm","node_modules","@openai");
  const pkg="codex-win32-"+process.arch;
  const arch=process.arch==="x64"?"x86_64":"aarch64";
  for(const root of [path.join(base,"codex","node_modules","@openai",pkg),path.join(base,pkg),path.join(base,"codex")]) {
    const known=path.join(root,"vendor",arch+"-pc-windows-msvc","bin","codex.exe");
    if(path.resolve(file).toLowerCase()!==known.toLowerCase())continue;
    try {
      if(fs.realpathSync.native(known).toLowerCase()!==known.toLowerCase())return out;
      const meta=JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8"));
      const match=typeof meta.version==="string" && meta.version.match(/^(\d+\.\d+\.\d+)(?:-win32-(?:x64|arm64))?$/);
      if(match && meta.name==="@openai/codex")return {...out,npm:true,version:match[1]};
    } catch (_) {return out;}
  }
  return out;
}
function featureStatus(configured,signal) {
  const info=installedCli(configured);
  if(!info.npm || signal.aborted)return Promise.resolve({});
  const bin=resolveCodexBinary(configured);
  return new Promise(resolve=>{
    execFile(bin,["features","list"],{cwd:path.dirname(bin),windowsHide:true,timeout:6500,signal,maxBuffer:200000},(err,stdout)=>{
      const values={};
      if(!err && !signal.aborted)for(const line of stdout.split(/\r?\n/)){
        const [name,phase,on]=line.trim().split(/\s+/);
        if(features.includes(name) && phase==="stable" && ["true","false"].includes(on))values[name]=on==="true";
      }
      resolve(values);
    });
  });
}

module.exports = { installedCli, featureStatus, features };
