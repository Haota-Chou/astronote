"use strict";

// A bounded grammar for worked examples. No evaluator, dynamic functions,
// implicit multiplication, variables, or guessed units.
const units=new Map();
for(const [kind,entries] of Object.entries({
  length:[[1,"m","米"],[1000,"km","千米","公里"],[.01,"cm","厘米"],[.001,"mm","毫米"]],
  time:[[1,"s","秒"],[60,"min","分钟"],[3600,"h","小时"],[.001,"ms","毫秒"]],
  mass:[[1,"kg","千克","公斤"],[.001,"g","克"],[.000001,"mg","毫克"]],
  speed:[[1,"m/s","米/秒"],[1/3.6,"km/h","千米/小时","公里/小时"]],
  area:[[1,"m²","m^2","平方米"],[1e6,"km²","km^2","平方千米"],[.0001,"cm²","cm^2","平方厘米"]],
  volume:[[1,"L","升"],[.001,"mL","毫升"],[1000,"m³","m^3","立方米"]],
  scalar:[[.01,"%","％"]]
}))for(const [value,...names] of entries)for(const name of names)units.set(name,{kind,value});

function expression(raw) {
  if(typeof raw!=="string" || raw.length>512)return;
  let s=raw.trim().replace(/\\(?:times|cdot)(?![a-z])|×/gi,"*").replace(/\\div(?![a-z])|÷/gi,"/")
    .replace(/\\(?:left|right)(?![a-z])|\\[,;! ]/g,"").replace(/−/g,"-").replace(/\\%/g,"%")
    .replace(/\\(?:mathrm|text)\{([^{}]{1,16})\}/g,"$1").replace(/\^\{([23])\}/g,"^$1");
  for(let k=0;k<5 && /\\(?:d|t)?frac/.test(s);k++)
    s=s.replace(/\\(?:d|t)?frac\{([^{}]{1,160})\}\{([^{}]{1,160})\}/g,"(($1)/($2))");
  let kind="scalar",scale=1;
  const suffix=/([a-zA-Z\u3400-\u9fff%％][a-zA-Z\u3400-\u9fff%％²³/^23]*)$/.exec(s);
  if(suffix && !/^e\d+$/i.test(suffix[1])) {
    const unit=units.get(suffix[1]);
    if(!unit)return;
    kind=unit.kind;scale=unit.value;s=s.slice(0,suffix.index).trim();
  }
  if(!s || /[^0-9eE+\-*\/^(). \t]/.test(s))return;
  const tokens=s.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[^\s]/ig);
  if(!tokens || tokens.length>160)return;
  let i=0;
  const take=t=>tokens[i]===t && (++i>0);
  function factor(){
    let sign=1;
    while(take("+") || take("-"))if(tokens[i-1]==="-")sign=-sign;
    let value;
    if(take("(")){value=sum();if(!take(")"))return NaN;}
    else value=Number(tokens[i++]);
    if(take("^")){
      const power=factor();if(Math.abs(power)>64 || !Number.isFinite(power))return NaN;
      value=value**power;
    }
    return sign*value;
  }
  function product(){
    let r=factor();
    while(take("*") || take("/"))r=tokens[i-1]==="*"?r*factor():r/factor();
    return r;
  }
  function sum(){
    let r=product();
    while(take("+") || take("-"))r=tokens[i-1]==="+"?r+product():r-product();
    return r;
  }
  const value=sum()*scale;
  if(i!==tokens.length || Number.isNaN(value))return;
  return {value,kind};
}

function checkEquality(raw) {
  if(typeof raw!=="string" || raw.length>1024 || /[<>!≈≠]=|==/.test(raw))return;
  const terms=raw.split(/[=＝]/);
  if(terms.length<2 || terms.length>16)return;
  let prev,checked=0,skipped=0;
  for(const term of terms) {
    const item=expression(term);
    if(prev && item){
      if(prev.kind!==item.kind) {
        if(prev.kind==="scalar" || item.kind==="scalar"){skipped++;prev=item;continue;}
        return {code:"dimension",checked:checked+1};
      }
      checked++;
      if(!Number.isFinite(prev.value) || !Number.isFinite(item.value))return {code:"nonfinite",checked};
      const error=Math.abs(prev.value-item.value),scale=Math.max(Math.abs(prev.value),Math.abs(item.value),1e-14);
      if(error>1e-9*scale)return {code:prev.kind==="scalar"?"arithmetic":"conversion",checked};
    }else if(prev || checked || !item)skipped++;
    prev=item;
  }
  if(checked)return {checked,partial:!!skipped};
}
module.exports = { expression, checkEquality };
