"use strict";

// Local lexical similarity with word boundaries for alphabetic words and
// overlapping character groups for unsegmented text. No remote embeddings.
const generic=new Set("一个 之前 知识 课件 题目 考试 课堂 主要 资料 需要 注意 选择 计算 课程 内容 答案 以下 文件 题型 进行 复习 计划 提纲 重点 对于 老师 the and or for with this that from about review lecture notes part".split(" "));
function normalize(text) {
  return String(text || "").normalize("NFKC").toLowerCase().replace(/[\u200b-\u200f\ufeff]/g,"");
}
const chunks=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[\p{L}\p{N}_]+/gu;
function terms(text) {
  const set=new Set();
  for (const match of normalize(text).matchAll(chunks)) {
    const t=match[0];
    if(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(t)) {
      const a=Array.from(t);
      for(let i=0;i<a.length-1;i++)for(let size=2;size<=4 && size+i<=a.length;size++) {
        const word=a.slice(i,i+size).join("");
        if(!generic.has(word))set.add(word);
      }
    } else if(t.length>=2 && t.length<=80 && !generic.has(t) && !/^\d+$/.test(t))set.add(t);
  }
  return set;
}
function overlap(query,other) {
  let n=0,weight=0,longest=0;
  const words=typeof other==="string"?terms(other):other;
  for(const word of query)if(words.has(word)) {
    n++;
    weight+=Math.min(4,word.length)-1;
    longest=Math.max(longest,word.length);
  }
  // Dice overlap with extra weight given to long, specific matches.
  return {n,weight,longest,ratio:n?2*n/(query.size+words.size):0};
}
function topicMatch(topic,material) {
  const a=terms(topic),b=overlap(a,material);
  return b.longest>=4 || b.longest>=3 && b.n>=2 || a.size===1 && b.n===1;
}
module.exports = { normalize, terms, overlap, topicMatch };
