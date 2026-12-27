// 仓库打卡表（打卡表.md）只读同步 —— 跟练页与仪表盘共用这一份源码。
// gen-synth.js 会把它原样内联进 practice.html 和 fm1-100day.html；改完这里要重跑生成器。
//
// 口径：网页只读仓库里的打卡表，把已打卡的天并进本机进度；不写回，没有账号。
// parse / merge 是纯函数，tests/checkin-sync.test.js 在 Node 里跑的就是这份源码；
// sync 负责 fetch 和页面上的状态提示（两页各有一个 <p id="syncStatus">）。
var FM1Checkin=(function(){
"use strict";

var FILE="打卡表.md";          // 相对路径，和页面同源
var TIMEOUT_MS=5000;           // 请求超时
var TOTAL_DAYS=100;
var STATUS_ID="syncStatus";
var OK_TEXT="已同步仓库打卡表";
var FAIL_TEXT="未读到仓库打卡表，使用本机记录";
var ALL=[true,true,true,true,true];
// 表头「固件版本」写成这些 = 没填
var FW_EMPTY=["","-","—","–","待填","待定","tbd","n/a","na","unknown","未知"];

function isBlank(v){return v==null||String(v).trim()===""}
function tsOf(date){return date?date+"T00:00:00.000Z":""}   // 打卡日期落在本机记录的 ts（UTC 零点）
function isDone(tasks){
  if(!Array.isArray(tasks)||tasks.length<5)return false;
  for(var i=0;i<5;i++)if(!tasks[i])return false;
  return true;
}

// 一行表格 → 去掉首尾竖棒后的格子。笔记里的 \| 是字面竖棒，不切开。
function cells(line){
  var out=[],cur="",i,ch;
  for(i=0;i<line.length;i++){
    ch=line.charAt(i);
    if(ch==="\\"&&line.charAt(i+1)==="|"){cur+="|";i++}
    else if(ch==="|"){out.push(cur);cur=""}
    else cur+=ch;
  }
  out.push(cur);
  for(i=0;i<out.length;i++)out[i]=out[i].trim();
  if(out[0]==="")out.shift();                   // 行首的竖棒
  if(out.length&&!out[out.length-1])out.pop();  // 行尾的竖棒
  return out;
}
function dateOf(s){
  var m=typeof s==="string"?/^(\d{4})-(\d{2})-(\d{2})$/.exec(s):null;
  return m&&+m[2]>=1&&+m[2]<=12&&+m[3]>=1&&+m[3]<=31?s:"";
}
function ratingOf(s){
  var m=/(\d+(?:\.\d+)?)/.exec(s==null?"":String(s));
  var n=m?Math.round(parseFloat(m[1])):0;
  return n>=1&&n<=5?n:0;
}
function unquote(s){var m=/^`([^`]*)`$/.exec(s);return m?m[1]:s}   // 头部汇总表的值习惯用反引号包着

// 打卡表原文 → {ok, rows, count, days, fw, earliest, latest}
//   ok      认出至少一行「天」才算打卡表（404 页、别的文件都算读不到）
//   rows    认出的天行数（含没打卡的）；count = 已打卡的天数
//   days    { "1": {date, rating, note}, ... } 只含 [x] 的天
// 不认识的行跳过；任何输入都不抛错。
function parse(text){
  var out={ok:false,rows:0,count:0,days:{},fw:"",earliest:"",latest:""};
  try{
    if(typeof text!=="string")return out;
    var lines=text.replace(/^\uFEFF/,"").split(/\r\n|\n|\r/);
    var fwRaw="",i,line,c,m,day;
    for(i=0;i<lines.length;i++){
      line=lines[i].trim();
      if(line.charAt(0)!=="|")continue;               // 不是表格行
      c=cells(line);
      if(c.length===2){if(c[0]==="固件版本")fwRaw=c[1];continue}   // 头部汇总表
      if(c.length<3)continue;
      m=/^(?:day\s*)?0*(\d{1,3})$/i.exec(c[0]);
      if(!m)continue;
      day=+m[1];
      if(day<1||day>TOTAL_DAYS)continue;
      out.rows++;
      if(out.days[day]||!/\[\s*[xX]\s*\]/.test(c[2]))continue;    // 同一天取第一条 [x]
      out.days[day]={date:dateOf(c[3]),rating:ratingOf(c[4]),note:c.slice(5).join("|")};
    }
    var dates=[];
    for(var k in out.days)if(out.days[k].date)dates.push(out.days[k].date);
    dates.sort();
    var fw=unquote(fwRaw);
    out.fw=FW_EMPTY.indexOf(fw.toLowerCase())<0?fw:"";
    out.earliest=dates[0]||"";
    out.latest=dates.length?dates[dates.length-1]:"";
    out.count=Object.keys(out.days).length;
    out.ok=out.rows>0;
  }catch(e){out={ok:false,rows:0,count:0,days:{},fw:"",earliest:"",latest:""}}
  return out;
}

// 并集，本机优先。返回 {state, changed, added, completed}，不改入参。
//   仓库已打卡 + 本机没有记录 → 新建该天：5 步全勾，日期 / 评分 / 笔记取表里的
//   仓库已打卡 + 本机有一部分   → 按完成处理；本机写过的笔记、评分、时间戳不动，空着的才从表里补
//   本机已完成                 → 永远保留，哪怕仓库是 [ ]
//   固件版本、起始日           → 本机为空才取表头 / 表里最早的打卡日期
// opts.fresh：本机 localStorage 里没有有效记录（全新访客）。页面在这种情况下临时给的
//   默认起始日、默认固件版本不算「本机有值」。
// 幂等：同样的输入再跑一次，changed=false，state 不变。
function merge(local,table,opts){
  var src=local&&typeof local==="object"?local:{};
  var t=table&&typeof table==="object"?table:{};
  var fresh=!!(opts&&opts.fresh);
  var next={};
  for(var k in src)next[k]=src[k];
  next.days={};
  var days=src.days&&typeof src.days==="object"?src.days:{};
  for(k in days)next.days[k]=days[k];
  var changed=false,added=[],completed=[];
  var td=t.days&&typeof t.days==="object"?t.days:{};
  for(k in td){
    var r=td[k]&&typeof td[k]==="object"?td[k]:{};
    var e=next.days[k];
    if(!e||typeof e!=="object"){
      next.days[k]={tasks:ALL.slice(),note:r.note||"",rating:r.rating||0,ts:tsOf(r.date)};
      added.push(+k);changed=true;continue;
    }
    var done=isDone(e.tasks),diff=false;
    var n={tasks:done?e.tasks:ALL.slice(),note:e.note,rating:e.rating,ts:e.ts};
    if(!done){completed.push(+k);diff=true}
    if(isBlank(n.note)&&r.note){n.note=r.note;diff=true}
    if(!n.rating&&r.rating){n.rating=r.rating;diff=true}
    if(!n.ts&&r.date){n.ts=tsOf(r.date);diff=true}
    if(diff){next.days[k]=n;changed=true}
  }
  var hasStart=!fresh&&!isBlank(next.start),hasFw=!fresh&&!isBlank(next.fw);
  if(!hasStart&&t.earliest&&next.start!==t.earliest){next.start=t.earliest;changed=true}
  if(!hasFw&&t.fw&&next.fw!==t.fw){next.fw=t.fw;changed=true}
  return {state:next,changed:changed,added:added,completed:completed,count:t.count||0};
}

function setStatus(ok,count){
  var el=typeof document==="object"&&document.getElementById(STATUS_ID);
  if(el)el.textContent=ok?OK_TEXT+" · "+count+" / "+TOTAL_DAYS:FAIL_TEXT;
}

// 取打卡表原文。cache:"no-cache" = 每次都向服务器重新验证，不吃 10 分钟的缓存；
// 超过 TIMEOUT_MS 就中止请求。离线、404、超时都会 reject，永不抛到外面。
function fetchText(){
  // 用 file:// 直接打开的页面读不了同目录文件（浏览器拦），这个请求注定失败，就不发了
  if(typeof location==="object"&&location.protocol==="file:")return Promise.reject(new Error("file"));
  var ctl=typeof AbortController==="function"?new AbortController():null;
  var opts={cache:"no-cache"};
  if(ctl)opts.signal=ctl.signal;
  var timer=ctl?setTimeout(function(){ctl.abort()},TIMEOUT_MS):null;
  function stop(){if(timer){clearTimeout(timer);timer=null}}
  if(typeof fetch!=="function")return Promise.reject(new Error("no fetch"));
  return fetch("./"+encodeURIComponent(FILE),opts)
    .then(function(res){if(!res.ok)throw new Error("HTTP "+res.status);return res.text()})
    .then(function(text){stop();return text},function(err){stop();throw err});
}
function reasonOf(err){
  if(err&&err.name==="AbortError")return "超过 "+(TIMEOUT_MS/1000)+" 秒没响应";
  var msg=(err&&err.message)||String(err);
  if(msg==="unrecognized")return "内容不是打卡表";
  if(msg==="file")return "页面是用 file:// 直接打开的";
  if(msg.slice(0,5)==="HTTP ")return msg;
  return "网络不可用";
}

// opts.apply(table)：页面把解析结果并进自己的 state，返回 merge() 的结果；只在有变化时才保存。
// 永不 reject：读不到就提示一句，页面照常用本机记录。
function sync(opts){
  opts=opts||{};
  return fetchText()
    .then(function(text){
      var table=parse(text);
      if(!table.ok)throw new Error("unrecognized");
      return table;
    })
    .then(function(table){
      var r=null;
      try{if(opts.apply)r=opts.apply(table)||null}
      catch(err){
        console.error("[fm1] 读到了打卡表，但并进本机记录时出错",err);
        setStatus(false,0);
        return;
      }
      setStatus(true,r&&typeof r.count==="number"?r.count:table.count);
    })
    .catch(function(err){
      console.warn("[fm1] "+FAIL_TEXT+"（"+reasonOf(err)+"）");
      setStatus(false,0);
    });
}

// 同步是异步的，落地前用户可能已经在操作。页面用 userTouched() 决定要不要重新定位「今天」。
var touched=false;
if(typeof document==="object"&&document.addEventListener){
  var mark=function(){touched=true};
  ["pointerdown","keydown","click","input"].forEach(function(ev){document.addEventListener(ev,mark,true)});
}

return {parse:parse,merge:merge,sync:sync,userTouched:function(){return touched},FILE:FILE,TIMEOUT_MS:TIMEOUT_MS,TOTAL_DAYS:TOTAL_DAYS};
})();
