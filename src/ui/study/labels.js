"use strict";

const { tr } = require("../../i18n/index.js");

function sourceLabels() {
  return {
    discovered:tr("Not read","未读"),opened:tr("Opened","已打开"),partial:tr("Partly read","已读部分"),
    complete:tr("All text returned","正文已取回"),analyzed:tr("Analyzed","已分析"),
    incorporated:tr("Linked in output","已写入双链"),reviewed:tr("Reviewed","已复核"),
    updated:tr("Source changed","原始资料已更新"),failed:tr("Read failed","读取失败"),
    teacher:tr("Teacher statement","老师明确说明"),course:tr("Course material","原始课件"),
    official:tr("Official source","官方资料"),user:tr("User","用户"),summary:tr("Model summary","模型总结"),
    extension:tr("Additional material","补充知识"),inference:tr("Inference","推测"),calculation:tr("Calculation","计算过程"),
    required:tr("On the exam","必考"),priority:tr("Priority","重点"),possible:tr("Possible","可能考"),
    optional:tr("Optional","选修"),excluded:tr("Explicitly excluded","明确不考"),
    unmentioned:tr("Not in the outline","提纲未提及"),absent_in_exams:tr("Not in past papers","历年未出现"),
    unlikely:tr("Estimated unlikely","推测概率低"),unknown:tr("Unknown","未知"),
    topic:tr("Topic","事项"),chapter:tr("Chapter","章节"),problem:tr("Problem","题目"),
    example:tr("Example","例题"),derivation:tr("Derivation","推导"),lab:tr("Lab","实验"),
    abstract:tr("Abstract","摘要"),methods:tr("Methods","方法"),experiment:tr("Experiments","实验部分"),
    data:tr("Original data","原始数据"),full_text:tr("Full text","全文"),schedule:tr("Schedule","日程"),
    slides:tr("Slides","课件"),assignment:tr("Assignments","作业"),exam:tr("Exam papers","试卷"),outline:tr("Outline","提纲"),
    not_verified:tr("Unverified","未验证"),outdated:tr("Source changed","原始资料已更新"),
    evidence_missing:tr("Missing evidence","缺少证据"),
    missing_example:tr("Example not checked","例题待核"),missing_derivation:tr("Derivation not checked","推导待核"),
    exclusion_unconfirmed:tr("Exclusion not confirmed","排除范围待确认"),conflict:tr("Conflicting evidence","证据有冲突"),
    plan:tr("Schedule","日程"),reference:tr("Reference","引用"),section:tr("Section","小节"),
    protected:tr("Protected content","受保护内容"),denied:tr("Not approved","未获授权"),unavailable:tr("Source unavailable","来源不可用"),
    image_unavailable:tr("Image not delivered to model","图片未送达模型"),
    invalid:tr("Invalid location","位置无效"),no_text:tr("No extractable text","未提取到正文"),read_failed:tr("Read failed","读取失败")
  };
}
const ranges=list=>(list || []).map(([a,b])=>a===b?a:a+"–"+b).join(", ");
const seconds=t=>Math.floor(t/60)+":"+String(Math.floor(t%60)).padStart(2,"0");
const times=list=>list?.map(([a,b])=>seconds(a)+"–"+seconds(b)).join(", ");
function shortLocation(ref) {
  return ref.page?"p. "+ref.page:ref.time!==undefined?seconds(ref.time):ref.heading?"#"+ref.heading:"";
}

module.exports = { sourceLabels, ranges, seconds, times, shortLocation };
