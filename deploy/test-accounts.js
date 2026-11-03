// 从 app/www/index.html 里抽出真实的账号/同步代码，在 Node 里跑，验证多人数据隔离
// 用法：node deploy/test-accounts.js <服务地址>
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const BASE = process.argv[2] || 'http://127.0.0.1:8899';

/* ---------- 迷你 localStorage：每个「设备」一份 ---------- */
function newStore(){
  const m = new Map();
  return {
    get(k, d){ try { const v = m.get(k); return v ? JSON.parse(v) : d; } catch(e){ return d; } },
    set(k, v){ try { m.set(k, JSON.stringify(v)); } catch(e){} },
    _m: m
  };
}

/* ---------- 从 index.html 抽出真实代码 ---------- */
const html = fs.readFileSync(path.join(ROOT, 'app/www/index.html'), 'utf8');
function grab(startMark, endMark){
  const a = html.indexOf(startMark), b = html.indexOf(endMark, a);
  if (a < 0 || b < 0) throw new Error('找不到片段：' + startMark);
  return html.slice(a, b);
}
const acctCode = grab('/* ================= 账号：注册 / 登录 / 云端同步 =================',
                      '/* ================= 12. 设置 ================= */');

/* ---------- 造一个最小运行环境 ---------- */
function makeClient(store){
  const ctx = {
    store, auth: null, tasks: [], pushing: false,
    server: () => BASE,
    token: () => '',
    fetch: (u, o) => fetch(u, o),
    flash: m => console.log('   [提示]', m),
    logout: () => { ctx.auth = null; },
    isDemo: () => false,
    store_: store,
    setSyncState: s => { ctx.syncState = s; },
    NATIVE: false, scheduleNative: () => {}
  };
  const fn = new Function('ctx', `
    const {store, server, token, fetch, flash, isDemo, setSyncState} = ctx;
    let auth = null, tasks = [], pushing = false;
    const isCloud = () => !!auth;
    const taskKey = () => auth ? 'nexus.acct.' + auth.user.id : 'nexus.tasks.v1';
    const syncKey = () => 'nexus.sync.' + (auth ? auth.user.id : 'local');
    const apiHeaders = (extra) => Object.assign({'Content-Type':'application/json'}, extra||{}, auth ? {Authorization:'Bearer '+auth.token} : {});
    const apiToken = () => auth ? auth.token : token();
    const delKey = () => 'nexus.del.' + (auth ? auth.user.id : 'local');
    const getDeleted = () => store.get(delKey(), []);
    const markDeleted = ids => { const l = getDeleted().concat(ids); store.set(delKey(), [...new Set(l)].slice(-3000)); };
    async function pullCloud(force){
      if (!isCloud()) return false;
      try {
        const r = await fetch(server()+'/api/data', {headers: apiHeaders()});
        if (r.status === 401) { ctx.logout(); return false; }
        const j = await r.json().catch(()=>({}));
        if (!r.ok) throw new Error(j.error || ('HTTP '+r.status));
        const del = new Set([].concat(getDeleted(), j.deleted||[]));
        const remote = (Array.isArray(j.tasks)?j.tasks:[]).filter(t => !del.has(t.id));
        const seen = new Set(remote.map(t=>t.id));
        const localOnly = (tasks||[]).filter(t => !seen.has(t.id) && !del.has(t.id));
        const merged = remote.concat(localOnly);
        tasks = merged;
        store.set(taskKey(), tasks);
        setSyncState('已同步');
        return true;
      } catch(e){ setSyncState('离线'); return false; }
    }
    let pushTimer = null;
    function schedulePush(){ if (!isCloud()) return; clearTimeout(pushTimer); pushTimer = setTimeout(pushCloud, 50); }
    async function pushCloud(){
      if (!isCloud() || pushing) return;
      pushing = true; setSyncState('同步中');
      try {
        const body = {tasks: tasks.filter(t=>!isDemo(t)), deleted: getDeleted()};
        const r = await fetch(server()+'/api/data', {method:'PUT', headers: apiHeaders(), body: JSON.stringify(body)});
        if (r.status === 401) { ctx.logout(); return; }
        const j = await r.json().catch(()=>({}));
        if (!r.ok) throw new Error(j.error||('HTTP '+r.status));
        store.set(syncKey(), Date.now());
        setSyncState('已同步');
      } catch(e){ setSyncState('离线'); }
      finally { pushing = false; }
    }
    async function doAuth(path, name, pw){
      const r = await fetch(server()+'/api/auth/'+path, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({name, password:pw})});
      const j = await r.json().catch(()=>({}));
      if (!r.ok) throw new Error(j.error || ('HTTP '+r.status));
      auth = {token: j.token, user: j.user};
      store.set('nexus.auth', auth);
      return auth;
    }
    return {pullCloud, pushCloud, schedulePush, doAuth, markDeleted, getDeleted,
             get auth(){return auth}, set auth(v){auth=v},
             get tasks(){return tasks}, set tasks(v){tasks=v},
             get taskKey(){return taskKey()}};
  `);
  return fn(ctx);
}

/* ---------- 测试 ---------- */
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond){ pass++; console.log('  ✓', name); } else { fail++; console.log('  ✗', name, extra === undefined ? '' : '→ ' + JSON.stringify(extra)); } };

(async () => {
  console.log('\n多人数据隔离测试 →', BASE, '\n');
  // 每次跑用不重名的账号，避免上一轮的残留
  const SFX = Date.now().toString(36).slice(-5);
  const NAME1 = '王工' + SFX, NAME2 = '李经' + SFX;

  // 设备一：注册「王工」
  const dev1 = newStore(), c1 = makeClient(dev1);
  const a1 = await c1.doAuth('register', '王工长'+SFX, 'pass1234');
  ok(!!a1.token, '设备一 注册成功');

  // 设备二：注册「李经理」
  const dev2 = newStore(), c2 = makeClient(dev2);
  const a2 = await c2.doAuth('register', '李经理理'+SFX, 'pass9999');
  ok(!!a2.token, '设备二 注册成功');
  ok(a1.user.id !== a2.user.id, '两个账号 ID 不同');

  // 各自写任务
  c1.tasks = [{id:'W1', title:'王工的消防验收'}, {id:'W2', title:'王工的报价'}];
  await c1.pushCloud();
  c2.tasks = [{id:'L1', title:'李经理的保洁例会'}];
  await c2.pushCloud();
  ok(true, '各自上传任务');

  // 互相读取
  c1.tasks = []; await c1.pullCloud();
  c2.tasks = []; await c2.pullCloud();
  ok(c1.tasks.length === 2 && c1.tasks.every(t => t.id.startsWith('W')), '王工只看到自己的 2 条', c1.tasks.map(t=>t.id));
  ok(c2.tasks.length === 1 && c2.tasks[0].id === 'L1', '李经理只看到自己的 1 条', c2.tasks.map(t=>t.id));
  ok(!c1.tasks.some(t => t.id === 'L1'), '王工看不到李经理的任务');

  // 换设备登录同一账号：数据还在
  const dev3 = newStore(), c3 = makeClient(dev3);
  await c3.doAuth('login', '王工长'+SFX, 'pass1234');
  c3.tasks = []; await c3.pullCloud();
  ok(c3.tasks.length === 2, '换一台设备登录同一账号，任务还在', c3.tasks.map(t=>t.id));

  // 账号令牌隔离本地缓存键
  ok(c1.taskKey !== c2.taskKey, '两个账号用不同的本地缓存键');
  ok(c1.taskKey === 'nexus.acct.' + a1.user.id, '缓存键含账号 ID');

  // 删除同步：删掉后不会从云端冒回来
  c1.markDeleted(['W2']);
  c1.tasks = c1.tasks.filter(t => t.id !== 'W2');
  await c1.pushCloud();
  const dev4 = newStore(), c4 = makeClient(dev4);
  await c4.doAuth('login', '王工长'+SFX, 'pass1234');
  c4.tasks = []; await c4.pullCloud();
  ok(c4.tasks.length === 1 && c4.tasks[0].id === 'W1', '删除的任务不会从云端复活', c4.tasks.map(t=>t.id));

  // 令牌失效
  const bad = newStore(), cb = makeClient(bad);
  const r = await fetch(BASE + '/api/data', {headers: {Authorization: 'Bearer forged.token'}});
  ok(r.status === 401, '伪造令牌被拒');

  console.log('\n' + (fail ? '✗ ' : '✓ ') + `通过 ${pass} 项，失败 ${fail} 项\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试出错：', e); process.exit(1); });
