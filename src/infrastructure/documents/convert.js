"use strict";

const { execFile, spawn } = require("child_process");
const { createHash } = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { passivePackage } = require("./passive.js");
const { documentLimit } = require("../../core/document.js");

const filters = {
  docx:"pdf:writer_pdf_Export",
  pptx:'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}',
  xlsx:'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}'
};
const cached = new WeakMap();
let installed;

// Resolve the machine installation, never a vault, PATH entry or document
// supplied program. No shell. soffice.bin owns the isolated process lifetime.
function installation() {
  if (process.platform !== "win32" || !process.env.SystemRoot) return null;
  if (!installed) installed = new Promise(resolve => {
    const exe = path.join(process.env.SystemRoot,"System32","reg.exe");
    execFile(exe,["query","HKLM\\SOFTWARE\\LibreOffice\\UNO\\InstallPath","/ve"],
      {windowsHide:true,timeout:2000,maxBuffer:8192},async (error,out) => {
        try {
          const dir = !error && /REG_SZ\s+([A-Za-z]:\\[^\r\n]+?)\s*$/i.exec(out)?.[1];
          if (!dir || !/\\program$/i.test(dir)) return resolve(null);
          const bin = path.join(dir,"soffice.bin");
          const stat = await fs.promises.lstat(bin);
          resolve(stat.isFile() && !stat.isSymbolicLink() ? bin : null);
        } catch (_) { resolve(null); }
      });
  });
  return installed;
}

// Windows ignores the POSIX mode flags on mkdir/writeFile. Remove inherited
// access before creating any file. Never change an ACL outside our fresh dir.
async function privateDirectory(dir) {
  const run = (program,args) => new Promise((resolve,reject)=>{
    const exe=path.join(process.env.SystemRoot,"System32",program);
    execFile(exe,args,{windowsHide:true,timeout:2500,maxBuffer:8192},(err,out)=>err ? reject(err) : resolve(out));
  });
  const sid=/"(S-1-\d+(?:-\d+){1,15})"\s*$/i.exec(await run("whoami.exe",["/user","/fo","csv","/nh"]))?.[1];
  if (!sid || await fs.promises.realpath(dir)!==dir) throw Error();
  await run("icacls.exe",[dir,"/inheritance:r","/grant:r","*"+sid+":(OI)(CI)F"]);
}

function configuration() {
  const settings = [
    ["Common/Security/Scripting","DisableMacrosExecution","true"],
    ["Common/Security/Scripting","MacroSecurityLevel","3"],
    ["Common/Security/Scripting","BlockUntrustedRefererLinks","true"],
    ["Writer/Content/Update","Link","2"], ["Calc/Content/Update","Link","2"],
    ["Jobs/Jobs/org.openoffice.Office.Jobs:Job['UpdateCheck']/Arguments","AutoCheckEnabled","false"]
  ];
  const items = settings.map(([p,n,v]) => '<item oor:path="/org.openoffice.Office.' + p +
    '"><prop oor:name="' + n + '" oor:op="fuse"' + (n === "AutoCheckEnabled" ? ' oor:type="xs:boolean"' : "") +
    '><value>' + v + '</value></prop></item>');
  return '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry" ' +
    'xmlns:xs="http://www.w3.org/2001/XMLSchema">' + items.join("") + '</oor:items>';
}

function exportFile(bin,folder,profile,kind,current,signal) {
  const sys = process.env.SystemRoot;
  const env = {SystemRoot:sys,WINDIR:sys,PATH:path.dirname(bin)+";"+path.join(sys,"System32"),HOME:folder,
    USERPROFILE:folder,APPDATA:folder,LOCALAPPDATA:folder,TEMP:folder,TMP:folder,SAL_DISABLE_OPENCL:"1"};
  const uri = "file:///" + profile.slice(0,3).replaceAll("\\","/") + profile.slice(3).split("\\").map(encodeURIComponent).join("/");
  const args = ["-env:UserInstallation=" + uri,"--headless","--invisible","--nologo","--nodefault",
    "--norestore","--nofirststartwizard","--convert-to",filters[kind],"--outdir",folder,path.join(folder,"document."+kind)];
  return new Promise((resolve,reject) => {
    if (signal.aborted || !current()) return resolve(-1);
    const proc = spawn(bin,args,{cwd:folder,env,stdio:"ignore",windowsHide:true,shell:false});
    const stop = () => proc.kill();
    const timer = setTimeout(stop,18000);
    signal.addEventListener("abort",stop,{once:true});
    proc.once("error",reject);
    proc.once("close",code => {
      signal.removeEventListener("abort",stop);
      clearTimeout(timer);
      resolve(code);
    });
  });
}

// A single per-turn PDF, identified by all source bytes. Never cache a path,
// a document object or credentials. Evict on cancellation or owner teardown.
async function officePdf(kind,bytes,current,signal,owner) {
  if (!Object.hasOwn(filters,kind) || !current()) return;
  const bin = await installation();
  if (!bin || !current()) return;
  const key = kind + ":" + createHash("sha256").update(bytes).digest("hex");
  const hit = owner && cached.get(owner);
  if (hit?.key === key) return hit.pdf;
  const data = await passivePackage(kind,bytes,current);
  if (!data || !current()) return;
  const temp = await fs.promises.realpath(os.tmpdir());
  if (!/^[A-Za-z]:\\/.test(temp)) return;
  const dir = await fs.promises.mkdtemp(path.join(temp,"astronote-read-"));
  const profile = path.join(dir,"profile");
  try {
    await privateDirectory(dir);
    if (!current()) return;
    await fs.promises.mkdir(path.join(profile,"user"),{recursive:true,mode:0o700});
    await fs.promises.writeFile(path.join(profile,"user","registrymodifications.xcu"),configuration(),{flag:"wx",mode:0o600});
    await fs.promises.writeFile(path.join(dir,"document."+kind),data,{flag:"wx",mode:0o600});
    let code = await exportFile(bin,dir,profile,kind,current,signal);
    // A new isolated installation can request one bootstrap restart.
    if (code === 81 && current()) code = await exportFile(bin,dir,profile,kind,current,signal);
    if (code !== 0 || !current()) return;
    const file = path.join(dir,"document.pdf");
    const info = await fs.promises.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size>documentLimit) return;
    const pdf = await fs.promises.readFile(file);
    if (!current() || pdf.length !== info.size || pdf.toString("ascii",0,5) !== "%PDF-") return;
    if (owner && !owner.aborted) {
      if (!hit) owner.addEventListener("abort",() => cached.delete(owner),{once:true});
      cached.set(owner,{key,pdf});
    }
    return pdf;
  } finally {
    const actual = await fs.promises.realpath(dir);
    if (actual === dir && path.dirname(actual) === temp && /^astronote-read-[A-Za-z0-9_-]{6}$/.test(path.basename(actual))) {
      await fs.promises.rm(actual,{recursive:true,maxRetries:6,retryDelay:150});
    }
  }
}

module.exports = { officePdf };
