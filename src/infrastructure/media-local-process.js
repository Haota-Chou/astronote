"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const identities=new WeakMap();
const programs={ytDlp:"yt-dlp",ffmpeg:"ffmpeg",ffprobe:"ffprobe"};
const cleanYt=["--ignore-config","--no-plugin-dirs","--no-js-runtimes","--no-remote-components","--no-cache-dir"];
const missing=reason=>Object.freeze({available:false,reason});
const win=()=>process.platform==="win32";

function localPath(file) {
  if (typeof file!=="string" || file.length>4096 || !path.isAbsolute(file) ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(file) || /^[\\/]{2}/.test(file)) return false;
  return !win() || /^[a-z]:[\\/][^:*?"<>|]+$/i.test(file);
}
function mediaExecutablePath(key,file) {
  if (!localPath(file)) return false;
  const name=path.basename(file).toLowerCase();
  const stem=win() ? name.slice(0,-4) : name;
  if (win() && !name.endsWith(".exe")) return false;
  if (key==="ytDlp") return /^yt-dlp(?:_(?:x86|arm64|macos|linux(?:_aarch64)?))?$/.test(stem);
  if (key!=="ffmpeg" && key!=="ffprobe") return false;
  return stem===key || stem.startsWith(key+"-") && /^(?:win-x86_64-)?v?[0-9]+(?:\.[0-9]+){0,3}$/.test(stem.slice(key.length+1));
}

async function inspect(file,key) {
  if (!mediaExecutablePath(key,file)) return null;
  try {
    const resolved=await fs.promises.realpath(file);
    // Snap dispatches /snap/bin/<app> by argv[0]. Bind both the named link
    // and the system launcher. No arbitrary shell or general wrapper qualifies.
    const snap=process.platform==="linux" && file==="/snap/bin/"+programs[key] && resolved==="/usr/bin/snap";
    if (!snap && !mediaExecutablePath(key,resolved)) return null;
    const stat=await fs.promises.stat(resolved);
    if (!stat.isFile() || !stat.size || !win() && !(stat.mode&0o111)) return null;
    const stamp=[stat.dev,stat.ino,stat.size,stat.ctimeMs,stat.mtimeMs];
    if (snap) {
      const alias=await fs.promises.lstat(file);
      if (!alias.isSymbolicLink()) return null;
      stamp.push(alias.dev,alias.ino,alias.ctimeMs,alias.mtimeMs);
    }
    return {key,path:snap ? file:resolved,bin:resolved,stamp:stamp.join("/")};
  } catch (_) { return null; }
}
function token(identity,version) {
  const result=Object.freeze({available:true,path:identity.path,...(version ? {version}:{})});
  identities.set(result,{...identity,checked:!!version});
  return result;
}
async function unchanged(id) {
  const now=await inspect(id.path,id.key);
  return now && now.path===id.path && now.bin===id.bin && now.stamp===id.stamp;
}

// GUI launchers often provide a minimal PATH. Only try fixed package manager
// locations after PATH. Never inspect the vault or search a drive recursively.
function packageDirs() {
  const env=process.env,home=(win() ? env.USERPROFILE:env.HOME) || os.homedir?.();
  if (win()) return [
    subdir(env.LOCALAPPDATA,"Microsoft","WinGet","Links"),subdir(home,"scoop","shims"),
    subdir(env.ProgramData,"chocolatey","bin"),"C:\\ProgramData\\chocolatey\\bin"
  ];
  const user=subdir(home,".local","bin");
  const brew=subdir(env.HOMEBREW_PREFIX,"bin");
  // Linuxbrew's system account is independent of the signed-in user's home.
  const linuxbrew=path.join("/","home","linuxbrew",".linuxbrew","bin");
  return process.platform==="darwin" ? [brew,"/opt/homebrew/bin","/usr/local/bin","/opt/local/bin",user] :
    ["/usr/local/bin","/usr/bin","/snap/bin",user,brew,linuxbrew];
}
function subdir(dir,...names) {
  return localPath(dir) ? path.join(dir,...names):null;
}
async function entries(dir,pattern,signal) {
  if (!localPath(dir) || signal?.aborted) return [];
  try {
    const names=await fs.promises.readdir(dir);
    return names.filter(name=>pattern.test(name)).sort().reverse().slice(0,12).map(name=>path.join(dir,name));
  } catch (_) { return []; }
}
async function pythonPrograms(key,dirs,signal) {
  const env=process.env;
  const python=/^Python3\d{1,2}(?:-32|-arm64)?$/i;
  const roots=[subdir(env.LOCALAPPDATA,"Programs","Python"),subdir(env.APPDATA,"Python"),env.ProgramFiles];
  const installs=await Promise.all(roots.map(dir=>entries(dir,python,signal)));
  for (const dir of dirs) {
    const root=/^Scripts$/i.test(path.basename(dir)) ? path.dirname(dir):dir;
    if (python.test(path.basename(root))) installs.push([root]);
  }
  const homes=Array.from(new Set(installs.flat())).slice(0,24);
  if (key==="ytDlp") return homes.map(home=>path.join(home,"Scripts","yt-dlp.exe"));
  const versions=/^ffmpeg-win-x86_64-v?\d+(?:\.\d+){0,3}\.exe$/i;
  const bundled=await Promise.all(homes.map(home=>{
    const lib=path.dirname(home)===roots[1] ? home:path.join(home,"Lib");
    return entries(path.join(lib,"site-packages","imageio_ffmpeg","binaries"),versions,signal);
  }));
  return bundled.flat();
}
async function findProgram(key,candidates,signal) {
  for (let i=0;i<candidates.length;i+=12) {
    if (signal?.aborted) return missing("stopped");
    const batch=await Promise.all(candidates.slice(i,i+12).map(file=>inspect(file,key)));
    if (signal?.aborted) return missing("stopped");
    const found=batch.find(Boolean);
    if (found) return token(found);
  }
  return missing(signal?.aborted ? "stopped":"not_found");
}

async function locate(key,config,signal) {
  const name=programs[key]+(win()?".exe":"");
  const manual=config?.[key];
  if (manual!==undefined && typeof manual!=="string") return missing("invalid_path");
  const value=manual?.trim();
  if (value) return mediaExecutablePath(key,value) ? findProgram(key,[value],signal):missing("invalid_path");
  const dirs=String(process.env.PATH || process.env.Path || "").split(path.delimiter)
    .map(dir=>dir.trim().replace(/^"(.*)"$/,"$1")).filter(localPath).slice(0,192);
  const candidates=Array.from(new Set([...dirs,...packageDirs().filter(localPath)])).map(dir=>path.join(dir,name));
  const result=await findProgram(key,candidates,signal);
  if (result.available || result.reason==="stopped" || !win() || key==="ffprobe") return result;
  return findProgram(key,await pythonPrograms(key,dirs,signal),signal);
}

// Discovery is side-effect free. Version probes and processing are separate
// calls made by the application only after native approval of these paths.
async function inventory(fn) {
  return Object.freeze(Object.fromEntries(await Promise.all(Object.keys(programs).map(async key=>[key,await fn(key)]))));
}
function discoverMediaTools(config,signal) {
  return inventory(key=>locate(key,config,signal));
}

function environment(dir) {
  const env={HOME:dir,USERPROFILE:dir,TMP:dir,TEMP:dir,TMPDIR:dir,
    APPDATA:dir,LOCALAPPDATA:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,
    PYTHONNOUSERSITE:"1",PYTHONUTF8:"1",PYTHONIOENCODING:"utf-8",LANG:"C.UTF-8",LC_ALL:"C.UTF-8",
    AV_LOG_FORCE_NOCOLOR:"1",PATH:"/usr/bin:/bin"};
  if (win()) {
    const root=process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
    if (!localPath(root)) throw Error("Invalid system directory");
    Object.assign(env,{SystemRoot:root,WINDIR:root,PATH:path.join(root,"System32")});
  }
  return env;
}

function execute(id,args,dir,{input,signal,timeout,limit,logLimit}) {
  return new Promise(resolve=>{
    if (signal?.aborted) return resolve({code:"stopped"});
    let child,problem,timer,done=false;
    const stdout=[],stderr=[];
    let size=0,logs=0;
    const abort=()=>stop("stopped");
    function stop(code) {
      if (problem || done) return;
      problem=code;
      try { child?.stdin.destroy();child?.kill("SIGKILL"); } catch (_) { /* Child already ended. */ }
    }
    function finish(status) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener("abort",abort);
      if (problem) resolve({code:problem});
      else resolve({status,out:Buffer.concat(stdout),log:Buffer.concat(stderr).toString("utf8")});
    }
    try {
      child=spawn(id.bin,args,{argv0:id.path,shell:false,windowsHide:true,cwd:dir,env:environment(dir),stdio:["pipe","pipe","pipe"]});
      timer=setTimeout(()=>stop("network_timeout"),timeout || 20000);
      signal?.addEventListener("abort",abort,{once:true});
      child.once("error",()=>{stop("tools_unavailable");finish(-1);});
      child.once("close",finish);
      child.stdin.on("error",err=>{ if (err.code!=="EPIPE" && err.code!=="EOF") stop("media_error"); });
      child.stdout.on("error",()=>stop("media_error"));
      child.stderr.on("error",()=>stop("media_error"));
      child.stdout.on("data",bytes=>{
        if ((size+=bytes.length)>(limit || 65536)) stop("local_limit");
        else if (!problem) stdout.push(bytes);
      });
      child.stderr.on("data",bytes=>{
        if ((logs+=bytes.length)>(logLimit || 131072)) stop("local_limit");
        else if (!problem) stderr.push(bytes);
      });
      if (signal?.aborted) abort();
      else child.stdin.end(input);
    } catch (_) { stop("tools_unavailable");finish(-1); }
  });
}

// An unforgeable object retained by the controller binds probe and use to
// the same file. Never accept executable paths or command-line flags from a tool call.
async function run(tool,key,args,opts,checking=false) {
  const id=identities.get(tool);
  if (!id || id.key!==key || !checking && !id.checked) return {code:"tools_unavailable"};
  if (opts.signal?.aborted) return {code:"stopped"};
  let dir,parent;
  try {
    parent=await fs.promises.realpath(os.tmpdir());
    if (!localPath(parent)) return {code:"tools_unavailable"};
    dir=await fs.promises.mkdtemp(path.join(parent,"astronote-media-"));
    if (!await unchanged(id)) return {code:"restricted"};
    return await execute(id,key==="ytDlp" ? [...cleanYt,...args]:args,dir,opts);
  } catch (_) { return {code:"tools_unavailable"}; }
  finally {
    if (dir && path.dirname(dir)===parent && /^astronote-media-[a-zA-Z0-9_-]+$/.test(path.basename(dir))) {
      try { await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:120}); }
      catch (_) { /* No source, output media, or credentials written here. */ }
    }
  }
}

async function probeMediaTools(config,signal) {
  const found=Object.keys(programs).some(k=>config?.[k] && typeof config[k]==="object") ?
    config : await discoverMediaTools(config,signal);
  return inventory(async key=>{
    const tool=found[key],id=identities.get(tool);
    if (!id || id.key!==key) return missing(tool?.available===false ? tool.reason : "not_found");
    const result=await run(tool,key,key==="ytDlp" ? ["--version"]:["-version"],{signal,timeout:9000},true);
    if (result.code || result.status) return missing(result.code || "probe_failed");
    const text=result.out.toString("utf8").trim();
    const version=key==="ytDlp" ? /^(\d{4}\.\d\d\.\d\d(?:\.\d+)?)(?:\s|$)/.exec(text)?.[1] :
      new RegExp("^"+key+" version ([a-zA-Z0-9_.+~-]{1,90})(?:\\s|$)").exec(text)?.[1];
    return version ? token(id,version) : missing("probe_failed");
  });
}

function verified(tools,key) {
  const id=identities.get(tools?.[key]);
  return !!(id?.checked && id.key===key);
}

module.exports={mediaExecutablePath,discoverMediaTools,probeMediaTools,verified,run};
