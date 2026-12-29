"use strict";

const { privateText, invalidNote } = require("../vault-operations.js");

function noteSections(text) {
  const lines=text.split("\n"),result=[];
  let offset=0,fence,yaml=/^\uFEFF?---\s*$/.test(lines[0]),comment=false;
  for(const [i,raw] of lines.entries()){
    const line=raw.replace(/\r$/,""),start=offset;
    offset+=raw.length+1;
    if(yaml){if(i && /^(?:---|\.\.\.)\s*$/.test(line))yaml=false;continue;}
    const marker=/^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if(fence){if(marker?.startsWith(fence) && marker===line.trim())fence="";continue;}
    if(comment || /^\s*<!--/.test(line)) {comment=!line.includes("-->");continue;}
    if(marker){fence=marker;continue;}
    const match=/^ {0,3}(#{1,6})[ \t]+(.{1,500})$/.exec(line);
    if(!match)continue;
    if(result.length)result.at(-1).end=start;
    result.push({line:i+1,title:match[2].replace(/\s+#+\s*$/,"").trim(),level:match[1].length,end:text.length});
  }
  return {sections:result,closed:!(fence || comment || yaml)};
}
function clipMarkdown(body,kind,label="") {
  if(typeof body!=="string" || !body.trim() || invalidNote(body) || privateText(body) ||
    invalidNote(label) || privateText(label) || /<%/.test(body+label))return null;
  const title=label.replace(/\s+/g," ").trim();
  const source=body.replace(/\r\n/g,"\n").replace(/^\n+|\n+$/g,"");
  const lines=source.split("\n");
  if(kind==="card" && title)return ["> [!question]- "+title,">",...lines.map(s=>s?"> "+s:">")].join("\n");
  if(kind==="review" && title)return ["- [ ] "+title,...lines.map(s=>s?"    "+s:"")].join("\n");
  return kind==="plain"?source:null;
}

function appendClip(before,body,heading) {
  const {closed,sections}=noteSections(before);
  if(!closed || !body)return null;
  const eol=before.includes("\r\n")?"\r\n":"\n";
  const end=heading?sections.find(h=>h.line===heading.line && h.title===heading.title)?.end:before.length;
  if(end==null)return null;
  const left=before.slice(0,end),right=before.slice(end);
  const gap=!left || left.endsWith(eol+eol)?"":left.endsWith(eol)?eol:eol+eol;
  const tail=right?eol+eol:!before || before.endsWith("\n")?eol:"";
  return left+gap+body.replace(/\r?\n/g,eol)+tail+right;
}

module.exports = { noteSections, clipMarkdown, appendClip };
