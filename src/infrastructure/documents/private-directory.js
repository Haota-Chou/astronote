"use strict";

const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");

// Create a *new* directory with a protected DACL. Never edit the permissions
// of an existing directory. No user command, vault path or document bytes go
// into the script. A failed creation or check must prevent all export I/O.
const createScript = [
  "$ErrorActionPreference='Stop'",
  "$parent=[IO.DirectoryInfo]::new($env:ASTRONOTE_OFFICE_PARENT)",
  "$link=[IO.FileAttributes]::ReparsePoint",
  "if(!$parent.Exists -or ($parent.Attributes -band $link) -or $parent.Name -cnotmatch '^astronote-read-[a-zA-Z0-9_-]{6}$'){throw 'parent'}",
  "$sub=[IO.DirectoryInfo]::new([IO.Path]::Combine($parent.FullName,'work'))",
  "if($sub.Exists -or [IO.File]::Exists($sub.FullName)){throw 'exists'}",
  "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
  "$acl=[Security.AccessControl.DirectorySecurity]::new()",
  "$acl.SetOwner($sid)",
  "$acl.SetAccessRuleProtection($true,$false)",
  "$rights=[Security.AccessControl.FileSystemRights]::FullControl",
  "$flags=[Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'",
  "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,$flags,'None','Allow'))",
  "$sub.Create($acl)",
  "$sub.Refresh()",
  "if(!$sub.Exists -or ($sub.Attributes -band $link)){throw 'target'}",
  "$actual=$sub.GetAccessControl()",
  "$type=[Security.Principal.SecurityIdentifier]",
  "$rules=$actual.GetAccessRules($true,$true,$type)",
  "if(!$actual.AreAccessRulesProtected -or !$actual.GetOwner($type).Equals($sid) -or $rules.Count -ne 1){throw 'owner'}",
  "$r=$rules[0]",
  "if($r.IsInherited -or !$r.IdentityReference.Equals($sid) -or $r.AccessControlType -ne 'Allow' -or $r.FileSystemRights -ne $rights -or $r.InheritanceFlags -ne $flags -or $r.PropagationFlags -ne 'None'){throw 'access'}",
  "[Console]::Out.Write('private')"
].join("\n");

async function privateOfficeFolder(parent,signal) {
  const root = process.env.SystemRoot;
  if (process.platform !== "win32" || !root || !/^[a-z]:\\[^\\/:*?"<>|]+$/i.test(root) ||
      !/^[a-z]:\\/i.test(parent) || !/^astronote-read-[A-Za-z0-9_-]{6}$/.test(path.basename(parent)) ||
      signal.aborted || await fs.promises.realpath(parent) !== parent) throw Error("office_directory");

  const exe = path.join(root,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const temp = path.dirname(parent);
  await new Promise((resolve,reject)=>{
    if (signal.aborted) return reject(Error("office_directory"));
    execFile(exe,["-NoLogo","-NoProfile","-NonInteractive","-Command",createScript],{
      windowsHide:true,shell:false,cwd:path.dirname(exe),timeout:6500,maxBuffer:8192,
      env:{SystemRoot:root,WINDIR:root,PATH:path.join(root,"System32"),TEMP:temp,TMP:temp,
        ASTRONOTE_OFFICE_PARENT:parent}
    },(error,out)=>error || out!=="private" ? reject(Error("office_directory")) : resolve());
  });
  // The child only creates the empty directory. Wait for it to exit even on
  // cancellation, so the caller can then dispose of the parent without a race.
  const dir = path.join(parent,"work");
  const stat = await fs.promises.lstat(dir);
  if (signal.aborted || !stat.isDirectory() || stat.isSymbolicLink() || await fs.promises.realpath(dir)!==dir ||
      (await fs.promises.readdir(dir)).length) throw Error("office_directory");
  return dir;
}

module.exports = { privateOfficeFolder };
