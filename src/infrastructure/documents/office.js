"use strict";

const { archive, attr, first, all, rid, relations } = require("./package.js");
const { wordSource } = require("./word.js");
const { slide } = require("./slides.js");
const { sharedStrings, worksheet, gridPage } = require("./sheets.js");

async function officeSource(kind,bytes,current) {
  const pkg=archive(bytes,current);
  if (kind==="docx") return wordSource(pkg,current);
  if (!["pptx","xlsx"].includes(kind)) throw Error();
  const slides = kind==="pptx";
  const part = slides ? "ppt/presentation.xml" : "xl/workbook.xml";
  const root = await pkg.xml(part), paths=await relations(pkg,part);
  const ordered = [], names = [];
  for (const node of all(root,slides ? "sldId" : "sheet")) {
    if (!slides && /^(hidden|veryHidden)$/i.test(attr(node,"state") || "")) continue;
    const path=paths.get(rid(node));
    if (!(slides ? /^ppt\/slides\/slide\d+\.xml$/ : /^xl\/worksheets\/sheet\d+\.xml$/).test(path)) throw Error();
    ordered.push(path);
    if (!slides) names.push((attr(node,"name") || "").slice(0,120));
  }
  if (!ordered.length) throw Error();
  const size=first(root,"sldSz");
  const width=1600, scale=width/(Number(attr(size,"cx")) || 12192000);
  const height=scale*(Number(attr(size,"cy")) || 6858000);
  if (slides && (height<100 || height>24000)) throw Error();
  const shared=slides ? [] : await sharedStrings(pkg,current);
  let last, index;
  async function load(page) {
    if (last && index===page) return last;
    const path=ordered[page-1];
    last=slides ? await slide(pkg,path,{width,height,scale},current) : await worksheet(pkg,path,shared,current,names[page-1]);
    index=page;
    return last;
  }
  return {kind,count:ordered.length,names:slides ? null : names,
    layout:slides ? "reconstructed slide (theme, fonts and effects may differ)" : "reconstructed visible worksheet with cached values",
    async text(i) {return (await load(i)).text;},
    async render(result) {
      const page=await load(result.page);
      return slides ? page.render() : gridPage(page.text,kind,result,current,page.figures,pkg);
    }
  };
}

module.exports = { officeSource };
