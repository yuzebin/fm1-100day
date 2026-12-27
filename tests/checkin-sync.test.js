// 仓库打卡表只读同步：解析与合并的单元测试 + 生成物一致性检查。
// 运行（仓库根目录）：node --test
const {test,describe}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const ROOT=path.join(__dirname,'..');
const SRC=fs.readFileSync(path.join(ROOT,'templates','checkin-sync.js'),'utf8');

// 原样执行页面里内联的那份源码（仓库自己的文件，不经打包/转译），拿到同一个 FM1Checkin。
// 在本 realm 里跑，产出的对象才能和测试里的字面量做 deepStrictEqual。
const FM1Checkin=vm.runInThisContext('(()=>{'+SRC+';return FM1Checkin})()',{filename:'templates/checkin-sync.js'});
const {parse,merge}=FM1Checkin;

// ---- 拼表助手：行之间必须有换行，统一走这里，免得手拼时粘成一行 ----
const row=(n,status,date='',rating='',note='')=>'| Day '+String(n).padStart(3,'0')+' | 主题 | '+status+' | '+date+' | '+rating+' | '+note+' |';
const T=(fw,...rows)=>'# FM-1 · Skiff 合成器 100 天打卡表\n\n| 项目 | 当前值 |\n| --- | --- |\n| 当前进度 | `1 / 100` |\n| 固件版本 | `'+fw+'` |\n\n| 天 | 主题 | 状态 | 日期 | 评分 | 笔记 |\n| --- | --- | --- | --- | --- | --- |\n'+rows.join('\n')+(rows.length?'\n':'');
const day1Only=T('待填',row(1,'[x]','2026-12-27'),row(2,'[ ]'));
const realFwTable=()=>T('Skiff 2.7.1',row(1,'[x]','2026-12-27'));
// 一个「存过记录」的本机状态
const local=(days,extra)=>Object.assign({start:'2026-12-20',fw:'Skiff',days:days||{}},extra||{});
const done=(ts)=>({tasks:[true,true,true,true,true],note:'',rating:0,ts:ts||''});

describe('parse：逐行取 [x] 的天及其日期 / 评分 / 笔记',()=>{
  test('空表：空串、空白、只有表头都算「不是打卡表」',()=>{
    for(const text of ['', '   \n\n', T('待填'), null, undefined, 123]){
      const t=parse(text);
      assert.equal(t.ok,false,'ok  '+String(text));
      assert.equal(t.rows,0);
      assert.equal(t.count,0);
      assert.deepEqual(t.days,{});
      assert.equal(t.fw,'');
      assert.equal(t.earliest,'');
    }
  });
  test('只有 Day 001 的表',()=>{
    const t=parse(day1Only);
    assert.equal(t.ok,true);
    assert.equal(t.rows,2);
    assert.equal(t.count,1);
    assert.deepEqual(t.days,{1:{date:'2026-12-27',rating:0,note:''}});
    assert.equal(t.earliest,'2026-12-27');
    assert.equal(t.latest,'2026-12-27');
    assert.equal(t.fw,'','占位值「待填」不取');
  });
  test('仓库里真实的 打卡表.md：100 行天，解析结果与文件里的 [x] 个数一致',()=>{
    const text=fs.readFileSync(path.join(ROOT,'打卡表.md'),'utf8');
    const t=parse(text);
    const checked=(text.match(/\[x\]/g)||[]).length;
    assert.equal(t.ok,true);
    assert.equal(t.rows,100);
    assert.equal(t.count,checked);
    assert.deepEqual(Object.keys(t.days).map(Number),Object.keys(t.days).map(Number).sort((a,b)=>a-b));
    for(const k in t.days)assert.ok(+k>=1&&+k<=100&&t.days[k].date,'Day '+k+' 必须在 1..100 且带合法日期');
    assert.equal(t.days[1].date,'2026-12-27','Day 001 的打卡日期是历史事实，不会变');
    assert.equal(t.earliest,'2026-12-27');
  });
  test('状态写法：[X] 与 [ x ] 也算打卡，[-] 不算',()=>{
    const t=parse(T('待填',row(1,'[X]','2026-12-27'),row(2,'[ x ]','2026-12-28'),row(3,'[-]','2026-12-29')));
    assert.deepEqual(Object.keys(t.days),['1','2']);
  });
  test('畸形行被忽略，不抛错',()=>{
    const t=parse([
      row(101,'[x]','2026-12-27'),                              // 超出 100 天
      row(0,'[x]','2026-12-27'),                                // 第 0 天
      '| Day abc | 主题 | [x] | 2026-12-27 |  |  |',             // 天数不是数字
      '| Day 002 | 少了竖棒 [x] 2026-12-27 |  |  |',             // 状态格错位
      'Day 003 | 主题 | [x] | 2026-12-27 |  |  |',               // 行首没有竖棒
      '- [x] Day 004 这不是表格行',
      '| Day 005 | 主题 | [x] |',                               // 缺日期 / 评分 / 笔记格：天照常算打卡，其余留空
      row(6,'[x]','2026-13-45','9','日期非法评分越界'),
      row(7,'[ ]','2026-12-27','5','没打卡的天不导入'),
      '| | | [x] | 2026-12-27 | 5 |  |',                         // 天数格为空
      '|||||',
      '| 固件版本 | 待填 |'
    ].join('\n'));
    assert.equal(t.ok,true);
    assert.deepEqual(Object.keys(t.days),['5','6']);
    assert.deepEqual(t.days[5],{date:'',rating:0,note:''});
    assert.deepEqual(t.days[6],{date:'',rating:0,note:'日期非法评分越界'});
    assert.equal(t.rows,4,'只有 Day 002 / 005 / 006 / 007 四行被认成天行；101、0 越界，其余不是表格行');
    assert.equal(t.earliest,'');
  });
  test('评分与笔记导入：4/5 取 4，转义竖棒还原，多出的格子并回笔记',()=>{
    const t=parse(T('待填',
      row(2,'[x]','2026-12-28','4/5','备份存到了网盘，Cutoff=64'),
      row(3,'[x]','2026-12-29','5 分',' cutoff `64` \\| resonance 12 '),
      row(4,'[x]','2026-12-30','3','带 竖棒 | 的笔记'),
      row(5,'[x]','2026-12-31','很好','评分不是数字就不导入')
    ));
    assert.deepEqual(t.days[2],{date:'2026-12-28',rating:4,note:'备份存到了网盘，Cutoff=64'});
    assert.deepEqual(t.days[3],{date:'2026-12-29',rating:5,note:'cutoff `64` | resonance 12'},'反引号是笔记的一部分，保留');
    assert.deepEqual(t.days[4],{date:'2026-12-30',rating:3,note:'带 竖棒|的笔记'},'没转义的竖棒把格子切开，按原顺序并回去');
    assert.deepEqual(t.days[5],{date:'2026-12-31',rating:0,note:'评分不是数字就不导入'});
    assert.equal(t.earliest,'2026-12-28');
    assert.equal(t.latest,'2026-12-31');
  });
  test('同一天出现多次：第一条 [x] 为准',()=>{
    const t=parse(T('待填',row(3,'[ ]'),row(3,'[x]','2026-12-29','1','第一次'),row(3,'[x]','2026-12-30','5','第二次')));
    assert.equal(t.rows,3);
    assert.equal(t.count,1);
    assert.deepEqual(t.days[3],{date:'2026-12-29',rating:1,note:'第一次'});
  });
  test('BOM 与 CRLF 不影响解析',()=>{
    const t=parse('\uFEFF'+day1Only.replace(/\n/g,'\r\n'));
    assert.equal(t.rows,2);
    assert.equal(t.count,1);
    assert.equal(t.days[1].date,'2026-12-27');
  });
  test('固件版本：取表头；占位值视为没填',()=>{
    assert.equal(parse(T('Skiff 2.7.1')).fw,'Skiff 2.7.1');
    assert.equal(parse('| 固件版本 | 2.7.1 |\n').fw,'2.7.1');
    for(const ph of ['待填','待定','—','-','','TBD','N/A'])assert.equal(parse(T(ph)).fw,'','占位值 '+ph);
  });
  test('404 页之类的 HTML 不算打卡表',()=>{
    const t=parse('<!doctype html><html><head><title>404</title></head><body>There isn\'t a GitHub Pages site here.</body></html>');
    assert.equal(t.ok,false);
    assert.equal(t.count,0);
  });
});

describe('merge：并集，本机优先，返回新状态且不改入参',()=>{
  test('本机没有记录 + 仓库已打卡：新建该天，5 步全勾，日期 / 评分 / 笔记取表里的',()=>{
    const r=merge(local(),parse(T('待填',row(1,'[x]','2026-12-27','4','表里的笔记'))));
    assert.equal(r.changed,true);
    assert.deepEqual(r.added,[1]);
    assert.deepEqual(r.state.days,{1:{tasks:[true,true,true,true,true],note:'表里的笔记',rating:4,ts:'2026-12-27T00:00:00.000Z'}});
  });
  test('本机部分完成 + 仓库已打卡：按完成处理，保留本机写的笔记和评分',()=>{
    const mine={tasks:[true,true,false,false,false],note:'本机笔记',rating:3,ts:'2026-12-28T10:00:00.000Z'};
    const r=merge(local({2:mine}),parse(T('待填',row(2,'[x]','2026-12-28','4','表里的笔记'))));
    assert.equal(r.changed,true);
    assert.deepEqual(r.added,[]);
    assert.deepEqual(r.completed,[2]);
    assert.deepEqual(r.state.days[2],{tasks:[true,true,true,true,true],note:'本机笔记',rating:3,ts:'2026-12-28T10:00:00.000Z'});
    assert.deepEqual(mine,{tasks:[true,true,false,false,false],note:'本机笔记',rating:3,ts:'2026-12-28T10:00:00.000Z'},'入参没被改');
  });
  test('本机部分完成、没写评分笔记：表里有就补上',()=>{
    const mine={tasks:[false,false,false,false,false],note:'',rating:0,ts:''};   // 页面渲染时惰性建出的空记录
    const r=merge(local({2:mine}),parse(T('待填',row(2,'[x]','2026-12-28','4','表里的笔记'))));
    assert.deepEqual(r.state.days[2],{tasks:[true,true,true,true,true],note:'表里的笔记',rating:4,ts:'2026-12-28T00:00:00.000Z'});
  });
  test('本机已完成、仓库也打卡：只补空着的笔记评分，不动本机写过的时间戳',()=>{
    const mine={...done('2026-12-28T10:00:00.000Z'),note:'本机写的',rating:2};
    const r=merge(local({2:mine}),parse(T('待填',row(2,'[x]','2026-12-28','5','表里的'))));
    assert.deepEqual(r.state.days[2],{...mine,note:'本机写的',rating:2,ts:'2026-12-28T10:00:00.000Z'});
    assert.equal(r.changed,false);
    const bare=local({2:done('')});
    const r2=merge(bare,parse(T('待填',row(2,'[x]','2026-12-28','5','表里的'))));
    assert.deepEqual(r2.state.days[2],{tasks:[true,true,true,true,true],note:'表里的',rating:5,ts:'2026-12-28T00:00:00.000Z'});
    assert.equal(r2.changed,true);
  });
  test('本机领先于仓库：本机已做的 1–3 天、仓库只有 Day 001 → 一个字节都不变',()=>{
    const mine=local({1:done('2026-12-27T01:00:00.000Z'),2:done('2026-12-28T01:00:00.000Z'),3:{tasks:[true,true,true,false,false],note:'进行中',rating:5,ts:'2026-12-29T01:00:00.000Z'}});
    const before=JSON.stringify(mine);
    const r=merge(mine,parse(day1Only));
    assert.equal(r.changed,false);
    assert.deepEqual(r.added,[]);
    assert.deepEqual(r.completed,[]);
    assert.equal(JSON.stringify(r.state),before);
    assert.equal(JSON.stringify(mine),before);
    assert.equal(r.state.days[3],mine.days[3],'没动过的天保持同一个对象');
  });
  test('仓库里是 [ ] 而本机已完成：不降级',()=>{
    const mine=local({1:done('2026-12-27T01:00:00.000Z'),2:done('2026-12-28T01:00:00.000Z')});
    const r=merge(mine,parse(T('待填',row(1,'[x]','2026-12-27'),row(2,'[ ]'),row(3,'[ ]','2026-12-29','5','没打卡的天连评分笔记也不碰'))));
    assert.equal(r.changed,false);
    assert.deepEqual(r.state.days[1],done('2026-12-27T01:00:00.000Z'));
    assert.deepEqual(r.state.days[2],done('2026-12-28T01:00:00.000Z'));
    assert.equal(r.state.days[3],undefined);
  });
  test('仓库领先于本机：一次补上多天，与本机原有的天合并',()=>{
    const mine=local({5:{tasks:[true,false,false,false,false],note:'',rating:0,ts:'2026-12-31T01:00:00.000Z'}});
    const r=merge(mine,parse(T('待填',row(4,'[x]','2026-12-30'),row(1,'[x]','2026-12-27'),row(3,'[x]','2026-12-29'))));
    assert.deepEqual(r.added,[1,3,4],'按天数升序补，与表里的行序无关');
    assert.deepEqual(Object.keys(r.state.days),['1','3','4','5']);
    assert.equal(r.state.days[5].tasks.filter(Boolean).length,1,'本机原有的天没动');
    assert.equal(r.state.days[5],mine.days[5]);
  });
  test('本机的 tasks 长度或类型不规整：仓库说打卡就算完成',()=>{
    const mine=local({2:{tasks:'x'},3:{tasks:[true,true]}});
    const r=merge(mine,parse(T('待填',row(2,'[x]','2026-12-28'),row(3,'[x]','2026-12-29'))));
    assert.deepEqual(r.state.days[2].tasks,[true,true,true,true,true]);
    assert.deepEqual(r.state.days[3].tasks,[true,true,true,true,true]);
  });
  test('固件版本与起始日的填补规则',()=>{
    const realFw=T('Skiff 2.7.1',row(1,'[x]','2026-12-27'));
    const phFw=T('待填',row(1,'[x]','2026-12-27'));
    const blankFw=local({},{fw:''});
    // 固件版本：本机为空且表头不是占位值才取
    assert.equal(merge(blankFw,parse(realFw)).state.fw,'Skiff 2.7.1');
    assert.equal(merge(local({}, {fw:undefined}),parse(realFw)).state.fw,'Skiff 2.7.1');
    assert.equal(merge(blankFw,parse(phFw)).state.fw,'','表头是占位值就不取');
    assert.equal(merge(local({}, {fw:'本机 2.5'}),parse(realFw)).state.fw,'本机 2.5','本机有值不动');
    assert.equal(merge(blankFw,parse(realFw)).changed,true);
    // 起始日：本机没有才取表里最早的打卡日期
    const three=T('待填',row(3,'[x]','2026-12-30'),row(1,'[x]','2026-12-27'),row(2,'[x]','2026-12-28'));
    assert.equal(merge(local({}, {start:''}),parse(three)).state.start,'2026-12-27','取最早，不是最新');
    assert.equal(merge(local(),parse(three)).state.start,'2026-12-20','本机有则不动');
    assert.equal(merge(local({}, {start:''}),parse(day1Only)).changed,true);
    assert.equal(merge(local({}, {start:''}),parse(T('待填'))).state.start,'','表里没有日期就保持没有');
    assert.equal(merge(local({}, {start:''}),parse(T('待填'))).changed,false);
  });
  test('全新访客（fresh）：页面给的默认起始日 / 固件版本不算「本机有值」',()=>{
    const fresh={start:'2026-12-30',fw:'Skiff',days:{}};            // load() 在没有本机记录时给的默认值
    const r=merge(fresh,parse(day1Only),{fresh:true});
    assert.equal(r.state.start,'2026-12-27','起始日取表里最早的打卡日期');
    assert.equal(r.state.fw,'Skiff','表头是占位值，保持默认');
    assert.equal(r.changed,true);
    assert.equal(merge(fresh,parse(realFwTable()),{fresh:true}).state.fw,'Skiff 2.7.1');
    const none=merge(fresh,parse(T('待填')),{fresh:true});
    assert.equal(none.state.start,'2026-12-30','表里没有日期，保持默认');
    assert.equal(none.changed,false);
    assert.equal(fresh.start,'2026-12-30','入参没被改');
  });
  test('重复执行幂等：第二次起 changed=false，状态逐字节不变',()=>{
    const cases=[
      [local(),day1Only],
      [local({2:{tasks:[true,false,false,false,false],note:'本机',rating:2,ts:'2026-12-28T01:00:00.000Z'},7:done()}),T('待填',row(1,'[x]','2026-12-27','4','笔记'),row(2,'[x]','2026-12-28','5','表'),row(3,'[x]','2026-12-29'),row(7,'[ ]'))],
      [local({}, {fw:''}),realFwTable()],
      [{start:'2026-12-30',fw:'Skiff',days:{}},T('Skiff 2.7.1',row(1,'[x]','2026-12-27'),row(2,'[x]','2026-12-28'))]
    ];
    for(const [mine,text] of cases){
      const t=parse(text);
      assert.equal(t.count,text.split('\n').filter(l=>/\[x\]/i.test(l)).length,'用例本身先自检：解析出的天数 = 表里的 [x] 行数');
      for(const fresh of [false,true]){
        const a=merge(mine,t,{fresh});
        const b=merge(a.state,t,{fresh});
        const c=merge(b.state,t,{fresh});
        assert.equal(b.changed,false,'第二次不应再有变化');
        assert.equal(c.changed,false);
        assert.equal(JSON.stringify(c.state),JSON.stringify(b.state));
        assert.equal(JSON.stringify(b.state),JSON.stringify(a.state));
      }
    }
  });
  test('本机状态里的其他字段原样保留',()=>{
    const mine=local({1:done('2026-12-27T09:00:00.000Z')},{schema:2});
    const r=merge(mine,parse(day1Only));
    assert.equal(r.state.schema,2);
    assert.deepEqual(r.state.days[1],done('2026-12-27T09:00:00.000Z'));
    assert.equal(r.changed,false);
  });
  test('入参缺失或不合法时不抛错',()=>{
    for(const [a,b] of [[null,null],[undefined,undefined],['x',{}],[{},'x'],[42,{days:null}],[{days:null},{days:{1:{}}}]]){
      const r=merge(a,b);
      assert.equal(typeof r.changed,'boolean');
      assert.equal(r.state&&typeof r.state.days,'object');
    }
  });
});

describe('生成物与源一致',()=>{
  test('practice.html 与 fm1-100day.html 都原样内联了 templates/checkin-sync.js',()=>{
    const inline=SRC.trim();
    const practice=fs.readFileSync(path.join(ROOT,'practice.html'),'utf8');
    const dash=fs.readFileSync(path.join(ROOT,'fm1-100day.html'),'utf8');
    assert.ok(practice.includes(inline),'practice.html 缺少共享脚本，先跑 node gen-synth.js');
    assert.ok(dash.includes(inline),'fm1-100day.html 缺少共享脚本，先跑 node gen-synth.js');
    for(const [name,html] of [['practice.html',practice],['fm1-100day.html',dash]]){
      assert.equal(html.split(inline).length-1,1,name+' 里共享脚本应恰好一份');
      assert.ok(html.includes('id="syncStatus"'),name+' 缺少状态提示元素');
      assert.ok(html.includes('FM1Checkin.sync('),name+' 没有调用同步');
      assert.equal(/<script[^>]+src=/.test(html),false,name+' 不外链脚本');
    }
  });
  test('practice.html 没有残留占位符',()=>{
    const practice=fs.readFileSync(path.join(ROOT,'practice.html'),'utf8');
    for(const ph of ['__CHECKIN_SYNC__','__DATA_JSON__','__PHASES_JSON__'])assert.equal(practice.includes(ph),false,'残留 '+ph);
  });
});
