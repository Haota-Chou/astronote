"use strict";

const { Menu, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { openPanel } = require("../study/panel.js");

function choices() {
  return [
    ["message-circle",tr("Explain","解释"),tr("Please explain the quoted passage.", "请解释或分析上述引用内容。")],
    ["sigma",tr("Derive the formula","完整推导公式"),tr("Derive this formula. Define each symbol, assumption and intermediate step.","请推导这个公式，写明符号、前提和中间步骤。")],
    ["lightbulb",tr("Give an example","举例说明"),tr("Explain this with a worked example.","请用一个完整例子说明这段内容。")],
    ["list-checks",tr("Check for errors","检查错误"),tr("Check for mistakes, explain each correction and flag uncertainties.","请检查错误，说明修改依据，标出尚不确定的地方。")],
    ["notebook-pen",tr("Create exercises","生成练习题"),tr("Create exercises on this topic. Put solutions after the questions.","围绕这段内容生成练习题，答案和解析放在题目后面。")],
    ["text",tr("Improve readability","改善可读性"),tr("Rewrite for clarity while preserving meaning and citations.","在保留原意和引用的前提下改善可读性。")],
    ["align-left",tr("Reformat","重新排版"),tr("Reformat as Obsidian Markdown, preserving facts, equations and links.","按 Obsidian Markdown 重新排版，保留事实、公式和链接。")],
    ["book-open",tr("Trace sources","查找知识来源"),tr("Trace the sources of these claims. Distinguish verified evidence from inference.","请查找这些结论的出处，分开列出已核实的证据与推测。")]
  ];
}

// Presets fill the original editable question box. Choosing one never sends
// the selection. Discovery stays in the local panel and bypasses no grant.
function selectionActions(plugin,bar,ctx,returnTo) {
  if(!Menu)return;
  const more=bar.ownerDocument.createElement("button");
  more.type="button";
  more.title=tr("Selection actions","选文操作");
  more.setAttribute("aria-label",more.title);
  more.setAttribute("aria-haspopup","menu");
  more.className="mais-sel-bar-btn mais-sel-more";
  setIcon(more,"more-horizontal");
  more.addEventListener("mousedown",e=>e.preventDefault());
  more.addEventListener("click",e=>{
    if(!e.isTrusted || plugin.selBarEl!==bar)return;
    e.stopPropagation();
    const menu=new Menu();
    for(const [icon,title,prompt] of choices()) {
      menu.addItem(item=>item.setTitle(title).setIcon(icon).onClick(()=>{
        if(ctx.containerEl && !ctx.containerEl.isConnected)return;
        plugin.showInlineAskBox(ctx,returnTo,prompt);
      }));
    }
    menu.addSeparator();
    menu.addItem(item=>item.setTitle(tr("Related materials","关联资料")).setIcon("network").onClick(async()=>{
      if(ctx.containerEl && !ctx.containerEl.isConnected)return;
      plugin.hideSelectionUi();
      const view=await plugin.activateView();
      if(view)openPanel(view,"related",{query:ctx.text.trim().replace(/\s+/g," "),start:ctx.text.length<=160});
    }));
    menu.showAtMouseEvent(e);
  });
  bar.append(more);
}

module.exports = { selectionActions };
