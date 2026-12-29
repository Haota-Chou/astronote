"use strict";

const path = require("path");
const fs = require("fs");
const { randomBytes, createCipheriv, createDecipheriv } = require("crypto");
const { execFile } = require("child_process");

const prepared=new WeakMap();
const header=Buffer.from("AS-LOCAL-01\0");

// Before Chromium has persisted its first Local State, a hard exit can
// orphan the otherwise valid OS-encrypted store. Only bootstrap *new Windows
// profiles* without that file. Existing installations keep their native store.
// Fixed .NET call, no shell parser for user input. Only a random 32-byte device
// key or its domain-specific protected envelope crosses the anonymous pipes.
const protectScript=[
  "$ErrorActionPreference='Stop'",
  "Add-Type -AssemblyName System.Security",
  "$scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser",
  "$purpose=[Text.Encoding]::UTF8.GetBytes('Astronote.LocalDraft.DeviceKey.1')",
  "$inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
  "if($inputBytes.Length -eq 32){$result=[Security.Cryptography.ProtectedData]::Protect($inputBytes,$purpose,$scope)}",
  "else{$result=[Security.Cryptography.ProtectedData]::Unprotect($inputBytes,$purpose,$scope);if($result.Length -ne 32){throw 'size'}}",
  "[Console]::Out.Write([Convert]::ToBase64String($result))"
].join("\n");
function currentUser(bytes) {
  const root=process.env.SystemRoot;
  if(!root || !/^[a-z]:\\[^\\/:*?"<>|]+$/i.test(root) || bytes.length>4096 || bytes.length<32)throw Error("unsupported_profile");
  const exe=path.join(root,"System32","WindowsPowerShell","v1.0","powershell.exe");
  return new Promise((resolve,reject)=>{
    const child=execFile(exe,["-NoLogo","-NoProfile","-NonInteractive","-Command",protectScript],{
      windowsHide:true,shell:false,cwd:path.dirname(exe),maxBuffer:16000,timeout:6500,
      env:{SystemRoot:root,WINDIR:root,PATH:path.join(root,"System32"),TEMP:process.env.TEMP,TMP:process.env.TMP}
    },(err,out)=>{
      const result=!err && Buffer.from(out.trim(),"base64");
      if(!result || (bytes.length===32 ? result.length<=32 || result.length>4096:result.length!==32))reject(Error("profile_protection"));
      else resolve(result);
    });
    child.stdin?.on("error",()=>reject(Error("profile_protection")));
    child.stdin?.end(bytes.toString("base64"));
  });
}
function wrapped(safe,key) {
  return {
    isEncryptionAvailable:()=>safe.isEncryptionAvailable(),
    encryptString(value) {
      const iv=randomBytes(12);
      const cipher=createCipheriv("aes-256-gcm",key,iv);
      cipher.setAAD(header);
      const body=cipher.update(value,"utf8"),end=cipher.final();
      return Buffer.concat([header,iv,cipher.getAuthTag(),body,end]);
    },
    decryptString(bytes) {
      if(!bytes.subarray(0,header.length).equals(header))return safe.decryptString(bytes);
      const first=header.length;
      const cipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(first,first+12));
      cipher.setAAD(header);
      cipher.setAuthTag(bytes.subarray(first+12,first+28));
      return Buffer.concat([cipher.update(bytes.subarray(first+28)),cipher.final()]).toString("utf8");
    }
  };
}
async function bootstrap(profile,safe,protect=currentUser) {
  const dir=path.join(profile,".astronote-private"),file=path.join(dir,"profile-v1.json");
  if(fs.existsSync(dir)){
    const stat=fs.lstatSync(dir);
    if(!stat.isDirectory() || stat.isSymbolicLink())throw Error("unsafe_storage");
  }
  if(!fs.existsSync(file)) {
    if(fs.existsSync(path.join(profile,"Local State")))return safe;
    if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
    const key=randomBytes(32);
    const bytes=await protect(key);
    const encoded=Buffer.from(safe.encryptString(key.toString("hex")));
    const content=JSON.stringify({version:1,device:bytes.toString("base64"),native:encoded.toString("base64")});
    try {
      fs.writeFileSync(file,content,{flag:"wx",mode:0o600,flush:true});
      if(fs.readFileSync(file,"utf8")!==content)throw Error("profile_protection");
      return wrapped(safe,key);
    }catch(e){if(e.code!=="EEXIST")throw e;}
  }
  const stat=fs.lstatSync(file);
  if(!stat.isFile() || stat.nlink!==1 || stat.isSymbolicLink() || stat.size>16000)throw Error("unsafe_storage");
  const row=JSON.parse(fs.readFileSync(file,"utf8"));
  if(row.version!==1 || typeof row.device!=="string" || typeof row.native!=="string")throw Error("profile_protection");
  let key;
  try {
    const text=safe.decryptString(Buffer.from(row.native,"base64"));
    if(/^[a-f0-9]{64}$/.test(text))key=Buffer.from(text,"hex");
  }catch(_) { /* previous first run ended before the host persisted Local State */ }
  if(!key) {
    const blob=Buffer.from(row.device,"base64");
    if(blob.length<=32)throw Error("profile_protection");
    key=await protect(blob);
    if(key?.length!==32)throw Error("profile_protection");
  }
  return wrapped(safe,key);
}
async function prepareProfile(app) {
  if(process.platform!=="win32" || !app?.appId || !app.vault?.adapter?.getBasePath?.())return;
  try {
    const remote=require("electron").remote, profile=remote.app.getPath("userData");
    if(!path.isAbsolute(profile) || !remote.safeStorage?.isEncryptionAvailable?.())return;
    prepared.set(app,await bootstrap(profile,remote.safeStorage));
  } catch(_) {prepared.set(app,null);}
}
function protectionFor(app,safe) {
  return prepared.has(app)?prepared.get(app):safe;
}

module.exports = { prepareProfile, protectionFor, bootstrap };
