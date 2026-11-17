// 星环 · 苹果版网关（独立服务，不改安卓 App 和主服务）
// - HTTPS 提供网页版 App（PWA，iPhone「添加到主屏幕」即可像 App 一样用）
// - /api/* 原样转发给主服务（默认 http://127.0.0.1:8787），账号、任务、AI 拆解、语音识别全部共用
// - Web Push：到点把提醒推到 iPhone 通知栏（iOS 16.4+，需从主屏图标打开过）
// - /gw/c/<key>：Siri 快捷指令 / 轻点背面一句话记任务
// - /gw/release：电脑端推送网页文件和本文件（发布口令鉴权），不用登录服务器
// 零依赖，Node 18+：node gateway.js
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto');

/* ---------- 配置：gateway.env（安装脚本生成） ---------- */
(function loadEnv(){
  const f = path.join(__dirname, 'gateway.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
})();
const env = process.env;
const PORT = +env.GW_PORT || 8443;
const UPSTREAM = (env.GW_UPSTREAM || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const WEB = path.resolve(env.GW_WEB || path.join(__dirname, 'web'));
const DATA = path.resolve(env.GW_DATA || path.join(__dirname, 'data'));
const CERT = env.GW_CERT || '', KEY = env.GW_KEY || '';          // 留空 = 纯 HTTP（只用于本机测试）
const RELEASE_TOKEN = env.RELEASE_TOKEN || '';
const CONTACT = env.GW_CONTACT || 'https://8.134.60.49:8443';   // VAPID 要求的联系方式，推送服务出问题时用
const REV = crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex').slice(0, 12);
fs.mkdirSync(DATA, {recursive: true});

/* ---------- 小工具 ---------- */
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
function readJSON(f, d){ try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch (e) { return d; } }
function writeJSON(f, v){ const p = path.join(DATA, f); fs.writeFileSync(p + '.tmp', JSON.stringify(v)); fs.renameSync(p + '.tmp', p); }
function send(res, code, obj){ res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}); res.end(JSON.stringify(obj)); }
function readRaw(req, max){
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > max) { no(Object.assign(new Error('内容太大'), {status: 413})); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks))); req.on('error', no);
  });
}
async function upstream(p, opt = {}){
  const r = await fetch(UPSTREAM + p, {...opt, signal: AbortSignal.timeout(opt.timeout || 70000)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'HTTP ' + r.status), {status: r.status});
  return j;
}
const authH = token => ({'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'});

/* ---------- Web Push：VAPID（RFC 8292）+ aes128gcm 加密（RFC 8291） ---------- */
function vapidKeys(){
  let v = readJSON('vapid.json', null);
  if (!v) {
    const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
    v = {pub: b64u(ec.getPublicKey()), priv: b64u(ec.getPrivateKey())};
    writeJSON('vapid.json', v);
  }
  return v;
}
const VAPID = vapidKeys();
const VAPID_KEY = crypto.createPrivateKey({key: {kty: 'EC', crv: 'P-256', d: VAPID.priv,
  x: b64u(unb64u(VAPID.pub).subarray(1, 33)), y: b64u(unb64u(VAPID.pub).subarray(33, 65))}, format: 'jwk'});

function vapidHeader(endpoint){
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({typ: 'JWT', alg: 'ES256'}));
  const body = b64u(JSON.stringify({aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: CONTACT}));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), {key: VAPID_KEY, dsaEncoding: 'ieee-p1363'});
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${VAPID.pub}`;
}

/** 按 RFC 8291 加密一条推送内容（单记录） */
function encryptPush(sub, payload){
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
  const asPub = ec.getPublicKey(), shared = ec.computeSecret(uaPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ct]);
}

/** 发一条推送；返回 'ok' / 'gone'（订阅已失效，该删）/ 'fail' */
async function push(sub, msg){
  try {
    const r = await fetch(sub.endpoint, {method: 'POST', signal: AbortSignal.timeout(15000), body: encryptPush(sub, JSON.stringify(msg)),
      headers: {'Authorization': vapidHeader(sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'TTL': '86400', 'Urgency': 'high'}});
    if (r.status === 404 || r.status === 410) return 'gone';
    if (!r.ok) { console.warn(`[push] ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`); return 'fail'; }
    return 'ok';
  } catch (e) { console.warn('[push] ' + e.message); return 'fail'; }
}

/* ---------- 订阅：每台 iPhone 一条，绑定登录账号 ---------- */
// subs.json: {endpoint: {sub, token, uid, name, at}}
async function subscribe(b){
  if (!b || !b.sub || !b.sub.endpoint || !b.sub.keys || !b.token) throw Object.assign(new Error('缺少订阅信息'), {status: 400});
  if (!/^https:\/\//.test(b.sub.endpoint)) throw Object.assign(new Error('订阅地址不对'), {status: 400});
  const me = await upstream('/api/auth/me', {headers: authH(b.token)});
  const subs = readJSON('subs.json', {});
  subs[b.sub.endpoint] = {sub: {endpoint: b.sub.endpoint, keys: {p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth}}, token: b.token, uid: me.user ? me.user.id : "", name: me.user ? me.user.name : "", at: Date.now()};
  writeJSON('subs.json', subs);
  console.log(`[sub] ${subs[b.sub.endpoint].name} 订阅提醒（共 ${Object.keys(subs).length} 台）`);
  return {ok: true};
}

/* ---------- 提醒调度：每分钟看一遍各账号的任务，到点的步骤推一条 ---------- */
// 提醒规则与安卓版一致：主步骤（截止点）提前 1 小时，其它步骤到点；已推过的记在 sent.json
const H = 36e5, MIN = 6e4;
const pad = n => String(n).padStart(2, '0');
const fmt = ts => { const d = new Date(ts + 8 * H); return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };   // 北京时间
const DOM_ZH = {ENG: '工程', BIZ: '业务', PROP: '物业', MISC: '杂项'};
let ticking = false;
async function tick(){
  if (ticking) return; ticking = true;
  try {
    const subs = readJSON('subs.json', {}), sent = readJSON('sent.json', {}), now = Date.now();
    const byToken = new Map();                              // 同一账号多台设备只拉一次任务
    for (const [ep, s] of Object.entries(subs)) { if (!byToken.has(s.token)) byToken.set(s.token, []); byToken.get(s.token).push(ep); }
    let dirty = false, subsDirty = false;
    for (const [token, eps] of byToken) {
      let data;
      try { data = await upstream('/api/data', {headers: authH(token), timeout: 15000}); }
      catch (e) { if (e.status === 401) { eps.forEach(ep => delete subs[ep]); subsDirty = true; console.log('[tick] 登录过期，移除订阅'); } continue; }
      for (const t of data.tasks || []) for (const [i, s] of (t.steps || []).entries()) {
        if (s.done) continue;
        const at = s.main ? s.due - H : (s.remind || s.due);
        if (!(at <= now && at > now - 15 * MIN)) continue;  // 只推最近 15 分钟内到点的，防止开机后补发一大堆
        const key = `${t.id}:${i}:${at}`;
        if (sent[key]) continue;
        sent[key] = now; dirty = true;
        const msg = {title: s.main ? `1 小时后截止 · ${s.t}` : `${DOM_ZH[t.domain] || '任务'} · ${s.t}`,
          body: `${s.main ? '截止 ' : ''}${fmt(s.due)} · ${t.title}${t.place ? ' · ' + t.place : ''}`, tag: key, taskId: t.id};
        for (const ep of eps) if (subs[ep] && await push(subs[ep].sub, msg) === 'gone') { delete subs[ep]; subsDirty = true; }
      }
      /* 协助任务：别人请我协助 / 我派出去的被接受、拒绝、完成，也推到通知栏（只推 1 天内的变化） */
      let as = null; try { as = await upstream('/api/assist', {headers: authH(token), timeout: 15000}); } catch (e) {}
      const evs = !as ? [] : [
        ...(as.in || []).filter(a => a.status === 'pending').map(a => ({key: `as:i:${a.id}`, at: a.created, title: `🤝 ${a.fromName} 请你协助`, body: `${a.sub || a.taskTitle} · ${a.steps.length} 步 · 打开星环接受或拒绝`, taskId: ''})),
        ...(as.out || []).filter(a => /accepted|rejected|done/.test(a.status)).map(a => ({key: `as:o:${a.id}:${a.status}`, at: a.updated,
          title: `🤝 ${a.toName} ${a.status === 'accepted' ? '接受了协助' : a.status === 'rejected' ? '拒绝了协助' : '完成了协助'}`,
          body: `${a.sub || a.taskTitle}${a.status === 'rejected' && a.reason ? ' · 理由：' + a.reason : ''}`, taskId: a.taskId}))];
      for (const ev of evs) {
        if (sent[ev.key] || !(ev.at > now - 864e5)) continue;
        sent[ev.key] = now; dirty = true;
        for (const ep of eps) if (subs[ep] && await push(subs[ep].sub, {title: ev.title, body: ev.body, tag: ev.key, taskId: ev.taskId}) === 'gone') { delete subs[ep]; subsDirty = true; }
      }
    }
    for (const k of Object.keys(sent)) if (sent[k] < now - 3 * 864e5) { delete sent[k]; dirty = true; }   // 只留 3 天的发送记录
    if (dirty) writeJSON('sent.json', sent);
    if (subsDirty) writeJSON('subs.json', subs);
  } catch (e) { console.warn('[tick] ' + e.message); }
  finally { ticking = false; }
}
setInterval(tick, 60 * 1000);

/* ---------- Siri / 轻点背面：一句话记任务 ---------- */
// 每个账号一个随机地址 /gw/c/<key>，快捷指令只需要粘贴这个地址，不用填口令
async function captureKey(token){
  const me = await upstream('/api/auth/me', {headers: authH(token)});
  const keys = readJSON('capkeys.json', {});
  let key = Object.keys(keys).find(k => keys[k].uid === me.user.id);
  if (!key) key = b64u(crypto.randomBytes(18));
  keys[key] = {uid: me.user.id, name: me.user.name, token, at: Date.now()};   // 每次打开都刷新令牌，防过期
  writeJSON('capkeys.json', keys);
  const last = readJSON('caplog.json', []).filter(e => e.key === key.slice(0, 6)).pop() || null;
  return {key, last};
}
/* 快捷指令请求记录（最近 40 条）：设置页显示「最近一次」，排查时也能看到请求到底到没到 */
function capLog(key, req, ok, msg, len){
  try {
    const k = readJSON('capkeys.json', {})[key], log = readJSON('caplog.json', []);
    log.push({at: new Date().toISOString(), key: String(key).slice(0, 6), who: k ? k.name : '(无效地址)', method: req.method,
      ct: String(req.headers['content-type'] || '').slice(0, 40), ua: String(req.headers['user-agent'] || '').slice(0, 60), len, ok, msg: String(msg).slice(0, 160)});
    writeJSON('caplog.json', log.slice(-40));
  } catch (e) { console.warn('[caplog] ' + e.message); }
}
function toTask(list, text){
  const now = Date.now(), ms = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : now + 864e5; };
  const multi = list.length > 1;                          // 拆出多块：并成一个主任务，每块作子任务
  const steps = list.flatMap(t => (t.steps || []).map(s => {
    const due = ms(s.due || t.due), main = !!s.main;
    return {t: String(s.t || s.title || t.title), due, main, ...(s.sub || multi ? {sub: String(s.sub || t.title)} : {}), done: false, remind: main ? due - H : due, notified: false};
  })).sort((a, b) => a.due - b.due);
  const f = list[0];
  return {id: 'T' + now.toString(36) + crypto.randomBytes(2).toString('hex').slice(0, 3), title: multi ? `${f.title} 等 ${list.length} 项` : f.title,
    domain: f.domain || 'MISC', people: [...new Set(list.flatMap(t => t.people || []))], place: f.place || '', prep: [...new Set(list.flatMap(t => t.prep || []))],
    due: Math.max(...list.map(t => ms(t.due))), steps, raw: text, repeat: f.repeat || null, created: now};
}
async function capture(key, text){
  const k = readJSON('capkeys.json', {})[key];
  if (!k) throw Object.assign(new Error('这个地址失效了：在 App 设置里重新复制快捷指令地址'), {status: 404});
  text = String(text || '').trim().slice(0, 2000);
  if (!text) throw Object.assign(new Error('没听到内容'), {status: 400});
  const now = new Date(Date.now() + 8 * H).toISOString().slice(0, 19) + '+08:00';
  const r = await upstream('/api/parse', {method: 'POST', headers: authH(k.token), body: JSON.stringify({text, now})});
  const t = toTask(r.tasks || [], text);
  const d = await upstream('/api/data', {headers: authH(k.token)});
  await upstream('/api/data', {method: 'PUT', headers: authH(k.token), body: JSON.stringify({tasks: [...(d.tasks || []), t], deleted: d.deleted || []})});
  const subs = new Set(t.steps.map(s => s.sub).filter(Boolean)).size;
  console.log(`[capture] ${k.name} · ${t.title}`);
  return {ok: true, title: t.title, say: `已记下：${t.title}${subs ? `，拆成 ${subs} 个子任务` : `，${t.steps.length} 步`}，截止 ${fmt(t.due)}`};
}

/* ---------- 自更新：网页文件 / 本文件（发布口令鉴权） ---------- */
async function release(req, q){
  if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) throw Object.assign(new Error('发布口令不对'), {status: 401});
  const file = String(q.get('file') || '').replace(/\\/g, '/');
  const body = await readRaw(req, 8 * 1024 * 1024);
  if (file === 'gateway.js') {
    if (!body.toString('utf8').includes('苹果版网关')) throw Object.assign(new Error('上传的不是 gateway.js'), {status: 400});
    const next = __filename.replace(/\.js$/, '') + '.next.js';
    fs.writeFileSync(next, body);
    try { require('child_process').execFileSync(process.execPath, ['--check', next], {stdio: 'pipe'}); }
    catch (e) { fs.unlinkSync(next); throw Object.assign(new Error('语法检查没通过：' + String(e.stderr || e.message).slice(0, 300)), {status: 400}); }
    fs.copyFileSync(__filename, __filename + '.bak'); fs.renameSync(next, __filename);
    setTimeout(() => process.exit(0), 300);               // systemd 用新代码拉起
    return {ok: true, file, size: body.length, restart: true};
  }
  if (!/^[\w.-]+(\/[\w.-]+)*$/.test(file) || file.split('/').some(p => p === '..' || p.startsWith('.'))) throw Object.assign(new Error('文件名不合法'), {status: 400});
  const dst = path.join(WEB, file);
  if (!dst.startsWith(WEB + path.sep)) throw Object.assign(new Error('文件名不合法'), {status: 400});
  fs.mkdirSync(path.dirname(dst), {recursive: true});
  fs.writeFileSync(dst + '.tmp', body); fs.renameSync(dst + '.tmp', dst);
  return {ok: true, file, size: body.length};
}

/* ---------- 静态文件 ---------- */
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon'};
function serveStatic(req, res, url){
  let p = decodeURIComponent(url); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(WEB, path.normalize(p));
  if (!f.startsWith(WEB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404, {'Content-Type': 'text/plain; charset=utf-8'}); return res.end('404'); }
    const ext = path.extname(f), noCache = ext === '.html' || p === '/sw.js' || ext === '.webmanifest';
    res.writeHead(200, {'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': noCache ? 'no-cache' : 'public, max-age=86400'});
    res.end(d);
  });
}

/* ---------- 转发 /api/* 给主服务 ---------- */
function proxy(req, res){
  const u = new URL(UPSTREAM + req.url), headers = {...req.headers, host: u.host};
  const up = http.request({hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers}, r => {
    res.writeHead(r.statusCode, r.headers); r.pipe(res);
  });
  up.on('error', e => send(res, 502, {error: '主服务连不上：' + e.message}));
  req.pipe(up);
}

/* ---------- 路由 ---------- */
async function handle(req, res){
  const [url, qs] = req.url.split('?'), q = new URLSearchParams(qs || '');
  try {
    if (url.startsWith('/api/')) return proxy(req, res);
    if (url === '/gw/health') return send(res, 200, {ok: true, rev: REV, subs: Object.keys(readJSON('subs.json', {})).length});
    if (url === '/gw/vapid') return send(res, 200, {key: VAPID.pub});
    if (url === '/gw/subscribe' && req.method === 'POST') return send(res, 200, await subscribe(JSON.parse((await readRaw(req, 16384)).toString('utf8') || '{}')));
    if (url === '/gw/test-push' && req.method === 'POST') {
      const b = JSON.parse((await readRaw(req, 16384)).toString('utf8') || '{}'), s = readJSON('subs.json', {})[b.endpoint];
      if (!s) return send(res, 404, {error: '这台设备还没开启提醒'});
      return send(res, 200, {result: await push(s.sub, {title: '星环 · 测试提醒', body: '收到这条，说明到点提醒能推到你的 iPhone 了', tag: 'test'})});
    }
    if (url === '/gw/capkey' && req.method === 'POST') return send(res, 200, await captureKey(JSON.parse((await readRaw(req, 16384)).toString('utf8') || '{}').token));
    if (url.startsWith('/gw/c/') && req.method === 'POST') {
      const raw = (await readRaw(req, 65536)).toString('utf8');
      let text = raw; try { const j = JSON.parse(raw); text = j.text != null ? j.text : raw; } catch (e) { }   // 快捷指令可能发 JSON，也可能发纯文本
      // 发 JSON 来的回 JSON（老配置取 say）；发纯文本/文件来的回一句话纯文本，快捷指令「显示结果」直接显示，不用再取词典值
      const asJSON = /json/i.test(req.headers['content-type'] || ''), key = url.slice(6);
      let out; try { out = await capture(key, text); capLog(key, req, true, out.say, raw.length); }
      catch (e) { capLog(key, req, false, e.message, raw.length); if (asJSON) throw e; out = {say: '没记上：' + e.message}; }
      if (asJSON) return send(res, 200, out);
      res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'});
      return res.end(out.say);
    }
    if (url.startsWith('/gw/c/')) {                       // 方法没改成 POST（默认 GET）也给一句明白话
      const msg = '没记上：「获取 URL 内容」展开后，方法要选 POST，请求体选「文件」→ 听写文本';
      capLog(url.slice(6), req, false, msg, 0);
      res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}); return res.end(msg);
    }
    if (url === '/gw/diag') {                              // 排查用（发布口令）：快捷指令请求到没到、结果如何
      if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) return send(res, 401, {error: 'unauthorized'});
      const keys = readJSON('capkeys.json', {});
      return send(res, 200, {rev: REV, subs: Object.keys(readJSON('subs.json', {})).length,
        capkeys: Object.values(keys).map(k => ({name: k.name, at: new Date(k.at).toISOString()})), caplog: readJSON('caplog.json', [])});
    }
    if (url === '/gw/release' && req.method === 'PUT') return send(res, 200, await release(req, q));
    if (url.startsWith('/gw/')) return send(res, 404, {error: 'not found'});
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, {error: 'method not allowed'});
    return serveStatic(req, res, url);
  } catch (e) { return send(res, e.status || 500, {error: e.message}); }
}

/* ---------- 启动：有证书走 HTTPS（证书每 6 小时重读一次，跟上自动续签） ---------- */
let server;
if (CERT && KEY) {
  const load = () => ({cert: fs.readFileSync(CERT), key: fs.readFileSync(KEY)});
  server = https.createServer(load(), handle);
  setInterval(() => { try { server.setSecureContext(load()); } catch (e) { console.warn('[tls] 重读证书失败：' + e.message); } }, 6 * H);
} else server = http.createServer(handle);
server.listen(PORT, '0.0.0.0', () => console.log(`星环苹果版网关 :${PORT} ${CERT ? 'HTTPS' : 'HTTP'} · 转发 ${UPSTREAM} · rev ${REV}`));
