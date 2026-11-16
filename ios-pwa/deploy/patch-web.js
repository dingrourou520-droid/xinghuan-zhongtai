// 把安卓版前端（app/www/index.html）改造成苹果网页版（ios-pwa/web/index.html）
// 安卓代码一行不动：每次安卓前端更新后，重新跑一遍即可同步到苹果版
// 用法：node ios-pwa/deploy/patch-web.js
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', '..'), SRC = path.join(ROOT, 'app/www'), WEB = path.join(__dirname, '..', 'web');
let s = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const rep = (a, b) => { if (!s.includes(a)) throw new Error('安卓版前端结构变了，找不到：' + a.slice(0, 80)); s = s.replace(a, b); };

/* ---------- 1. 头部：主屏安装、全屏、刘海安全区 ---------- */
rep(`<meta name="theme-color" content="#05070c">`, `<meta name="theme-color" content="#05070c">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icons/icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="星环">`);

/* ---------- 2. 同源：所有接口走网关（网关转发给主服务） ---------- */
rep(`const DEFAULT_SERVER = 'http://8.134.60.49:8787';`, `const DEFAULT_SERVER = location.origin;                 // 苹果网页版：接口都走本站网关`);
rep(`const server = () => (store.get('nexus.server', '') || DEFAULT_SERVER).replace(/\\/+$/, '');`, `const server = () => DEFAULT_SERVER;`);

/* ---------- 3. 只有安卓才有的东西：悬浮球、电池白名单、APK 更新、服务地址 / 口令 ---------- */
rep(`@media (prefers-reduced-motion:reduce)`, `/* 苹果网页版：隐藏安卓专属功能；顶部让出刘海 */
#btnMin,.field:has(#apiUrl),.field:has(#apiTok),.cap-row:has(#btnTest),.field:has(#lgUrl),
.cap-row:has(#btnOverlay),#permNote,.field:has(+ .cap-row #btnOverlay),.cap-row:has(#btnUpd),.field:has(+ .cap-row #btnUpd){display:none!important}
#app{padding-top:env(safe-area-inset-top,0px)}
.toast{top:calc(12px + env(safe-area-inset-top,0px))}
.iosbar{display:none;position:fixed;left:12px;right:12px;bottom:calc(96px + env(safe-area-inset-bottom,0px));z-index:35;padding:12px 14px;border-radius:14px;
  background:rgba(13,20,34,.96);border:1px solid var(--line2);box-shadow:0 18px 40px -12px rgba(0,0,0,.75);font-size:13px;line-height:1.6;color:var(--tx)}
.iosbar.on{display:block}
.iosbar b{color:var(--cyan)}
.iosbar button{float:right;margin-left:10px;color:var(--dim);font-size:12px}
.sclink{display:flex;gap:8px;margin-top:8px}
.sclink input{flex:1;min-width:0;height:38px;border-radius:var(--r-sm);border:1px solid var(--line2);background:rgba(255,255,255,.035);color:var(--tx);padding:0 10px;font:12px var(--code)}
.steps-ol{margin:8px 0 0;padding-left:20px;font-size:12.5px;color:var(--dim);line-height:1.8}
.steps-ol b{color:var(--tx);font-weight:500}
@media (prefers-reduced-motion:reduce)`);

/* ---------- 4. 设置页：iPhone 提醒 + Siri 快捷指令 ---------- */
rep(`  <div class="cap-row"><button class="btn" id="btnResplitAll">`, `  <div class="field"><label>到点提醒（推到 iPhone 通知栏）</label></div>
  <div class="cap-row" style="margin-top:0;flex-wrap:wrap"><button class="btn pri" id="btnPush">开启提醒</button><button class="btn" id="btnPushTest">发一条测试</button><span class="cap-hint" id="pushHint">需要先登录，并从主屏幕图标打开星环</span></div>
  <div class="field"><label>Siri / 轻点背面 · 一句话记任务</label></div>
  <div id="scBox" class="note" style="margin-top:0">登录后这里会给出你专属的快捷指令地址。</div>
  <div class="cap-row"><button class="btn" id="btnResplitAll">`);

/* ---------- 5. 底部提示条：还没装到主屏时教一下 ---------- */
rep(`<button class="fab" id="fab"`, `<div class="iosbar" id="iosbar"><button id="iosbarX">知道了</button>装到主屏幕，像 App 一样用：点 Safari 底部 <b>分享</b> → <b>添加到主屏幕</b>。之后从主屏图标打开，才能收到提醒。</div>
<button class="fab" id="fab"`);

/* ---------- 6. 苹果网页版不走 APK 更新；安卓升级时的「旧任务重拆」询问对新装的 iPhone 没意义 ---------- */
rep(`stars(); resize(); initUpdate();`, `stars(); resize();`);
rep(`  if (store.get('nexus.resplitAsked', false) || !apiToken()) return;`, `  if (true) return;`);

/* ---------- 7. 语音：浏览器录音 → 16k WAV 分段 → /api/asr（与安卓云端听写同一接口） ---------- */
rep(`function startRec(target, btn, hint){
  if (NATIVE && P.SpeechRecognition) return startNativeRec(target, btn, hint);`, `/* iPhone 上没有可靠的网页语音识别：自己录音，按停顿切段（每段 ≤25 秒）交给云端转文字 */
let webRec = null;
async function startWebRec(target, btn, hint){
  const say = hint || flash;
  if (webRec) { webRec.stop(); return; }
  if (!isCloud()) return say('语音转文字要连云端：先在设置里登录账号');
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !navigator.mediaDevices) return say('这个浏览器不能录音，可以用输入法自带的语音键');
  const ctx = new AC();                                  // 必须在点击里同步创建，iOS 才肯出声
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}}); }
  catch (e) { ctx.close(); return say('没有麦克风权限：设置 → 星环（或 Safari）→ 麦克风 → 允许'); }
  await ctx.resume();
  const src = ctx.createMediaStreamSource(stream), proc = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain();
  mute.gain.value = 0; src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  const ratio = ctx.sampleRate / 16000, FRAME = 1600;     // 100ms 一帧
  let acc = [], seg = [], segFrames = 0, spoke = false, silent = 0, idle = 0, total = 0, floor = .01, chain = Promise.resolve(), err = '';
  let text = target.value.trim(); if (text && !/[。，；！？、]$/.test(text)) text += '，';
  const show = () => { target.value = text; target.dispatchEvent(new Event('input')); };
  const wav = frames => {
    const n = frames.reduce((a, f) => a + f.length, 0), b = new DataView(new ArrayBuffer(44 + n * 2)), w = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, 16000, true); b.setUint32(28, 32000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, 'data'); b.setUint32(40, n * 2, true);
    let o = 44; for (const f of frames) for (const v of f) { b.setInt16(o, Math.max(-1, Math.min(1, v)) * 0x7fff, true); o += 2; }
    return new Blob([b], {type: 'audio/wav'});
  };
  const upload = frames => { const body = wav(frames); chain = chain.then(async () => {
    try {
      const r = await fetch(server() + '/api/asr', {method: 'POST', body, headers: {'Content-Type': 'audio/wav', Authorization: 'Bearer ' + auth.token}});
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 401 ? '登录过期了，重新登录一下' : (j.error || 'HTTP ' + r.status));
      if (j.text) { text += j.text; show(); }
    } catch (e) { err = e.message || String(e); say('有一段没识别出来：' + err); }
  }); };
  const frame = f => {
    let sum = 0; for (const v of f) sum += v * v;
    const rms = Math.sqrt(sum / f.length), voice = rms > Math.max(.012, floor * 2.5);
    if (!voice) floor = floor * .95 + rms * .05;
    seg.push(f); segFrames++; total++;
    if (voice) { spoke = true; silent = 0; idle = 0; } else { silent++; idle++; }
    if (total % 10 === 0) say(\`正在听 \${Math.floor(total / 600)}:\${pad(Math.floor(total / 10) % 60)} · 说完再点一次麦克风\`);
    if (segFrames >= 250 || (spoke && silent >= 9 && segFrames >= 15)) { if (spoke) upload(seg); seg = []; segFrames = 0; spoke = false; silent = 0; }
    if (idle >= 300) stop();                               // 半分钟没说话：自动收工
  };
  proc.onaudioprocess = ev => {
    const inp = ev.inputBuffer.getChannelData(0);
    for (let i = 0; i < inp.length / ratio; i++) {        // 简单降采样到 16k
      const a = Math.floor(i * ratio), z = Math.min(inp.length, Math.floor((i + 1) * ratio)); let v = 0;
      for (let j = a; j < z; j++) v += inp[j];
      acc.push(v / Math.max(1, z - a));
      if (acc.length >= FRAME) { frame(Float32Array.from(acc)); acc = []; }
    }
  };
  const stop = () => {
    if (!webRec) return; webRec = null;
    proc.onaudioprocess = null; try { src.disconnect(); proc.disconnect(); } catch (e) {}
    stream.getTracks().forEach(t => t.stop()); ctx.close();
    if (spoke) upload(seg);
    btn.classList.remove('rec'); say('识别中…');
    chain.then(() => say(err && !text ? err : '识别完成，可以修改后提交'));
  };
  webRec = {stop};
  btn.classList.add('rec'); say('正在听… 说完再点一次麦克风');
}
function startRec(target, btn, hint){
  if (!NATIVE) return startWebRec(target, btn, hint);
  if (NATIVE && P.SpeechRecognition) return startNativeRec(target, btn, hint);`);

/* ---------- 8. 推送提醒 / 快捷指令 / 安装提示 / Service Worker ---------- */
rep(`pingCore(); setInterval(pingCore, 60000);`, `pingCore(); setInterval(pingCore, 60000);
/* ================= 苹果网页版：推送提醒 + Siri 快捷指令 ================= */
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const b64uBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const swReady = 'serviceWorker' in navigator ? navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).catch(e => { console.warn('SW', e); return null; }) : Promise.resolve(null);
async function subscribePush(){
  const reg = await swReady;
  if (!reg || !('pushManager' in reg)) throw new Error(isIOS && !standalone ? '先「添加到主屏幕」，再从主屏图标打开星环' : '这个浏览器不支持推送');
  const {key} = await (await fetch('/gw/vapid')).json();
  const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: b64uBytes(key)});
  const r = await fetch('/gw/subscribe', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({sub: sub.toJSON(), token: auth.token})});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return sub;
}
function pushUI(){
  const on = store.get('nexus.push', false) && 'Notification' in window && Notification.permission === 'granted';
  $('#btnPush').textContent = on ? '提醒已开启 ✓' : '开启提醒';
  $('#pushHint').textContent = !isCloud() ? '先登录账号：提醒按账号推送' : isIOS && !standalone ? '先「添加到主屏幕」，再从主屏图标打开星环' : on ? '到点会推到通知栏，锁屏也能收到' : '点「开启提醒」，在弹窗里选「允许」';
}
$('#btnPush').onclick = async () => {
  if (!isCloud()) return flash('先登录账号，提醒按账号推送');
  if (!('Notification' in window)) return flash(isIOS && !standalone ? '先「添加到主屏幕」，再从主屏图标打开星环' : '这个浏览器不支持通知');
  const perm = await Notification.requestPermission();      // 必须是点击里第一个异步动作，iOS 才弹授权
  if (perm !== 'granted') return flash('没有允许通知：设置 → 通知 → 星环 → 允许通知');
  try { await subscribePush(); store.set('nexus.push', true); flash('提醒已开启：到点推到通知栏'); }
  catch (e) { flash('开启失败：' + (e.message || e)); }
  pushUI();
};
$('#btnPushTest').onclick = async () => {
  try {
    const reg = await swReady, sub = reg && reg.pushManager && await reg.pushManager.getSubscription();
    if (!sub) return flash('先点「开启提醒」');
    const r = await fetch('/gw/test-push', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({endpoint: sub.endpoint})});
    const j = await r.json().catch(() => ({}));
    flash(r.ok && j.result === 'ok' ? '测试提醒已发出，看一眼通知栏' : '发送失败：' + (j.error || j.result || r.status));
  } catch (e) { flash('发送失败：' + (e.message || e)); }
};
/* Siri / 轻点背面：每个账号一个专属地址，快捷指令里粘贴即可 */
async function shortcutUI(){
  const box = $('#scBox');
  if (!isCloud()) { box.textContent = '登录后这里会给出你专属的快捷指令地址。'; return; }
  try {
    const r = await fetch('/gw/capkey', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({token: auth.token})});
    const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
    const url = location.origin + '/gw/c/' + j.key;
    const L = j.last, ago = L ? Math.max(0, Math.round((Date.now() - Date.parse(L.at)) / 60000)) : 0;
    const lastLine = !L ? '<b style="color:var(--dim)">还没收到过快捷指令的请求</b>：说明手机那边没发出来——先在快捷指令 App 里点一下「记到星环」试试'
      : \`最近一次（\${ago < 1 ? '刚刚' : ago < 60 ? ago + ' 分钟前' : Math.round(ago / 60) + ' 小时前'}）：<b style="color:\${L.ok ? 'var(--cyan)' : '#ff6b78'}">\${esc(L.ok ? L.msg : '失败 · ' + L.msg)}</b>\`;
    box.innerHTML = \`<div style="font-size:12.5px;line-height:1.6;margin-bottom:8px">\${lastLine}</div>
      <div class="sclink"><input id="scUrl" readonly value="\${esc(url)}"><button class="btn" id="scCopy">复制地址</button></div>
      <div class="cap-row" style="margin-top:8px"><a class="btn pri" href="guide.html#k=\${encodeURIComponent(j.key)}" style="text-decoration:none">看图解（每步都有截图）</a></div>
      <ol class="steps-ol"><li>快捷指令 App → 右上角 <b>＋</b></li>
      <li>加 <b>听写文本</b></li>
      <li>加 <b>获取 URL 内容</b>：URL 粘贴上面的地址；展开 ⌄，方法 <b>POST</b>，请求体 <b>文件</b>，文件选「听写文本」</li>
      <li>加 <b>显示结果</b></li>
      <li>命名 <b>记到星环</b>。说「嘿 Siri，记到星环」即可；还能设成轻点背面两下</li></ol>
      <div style="margin-top:6px;color:var(--mute)">这个地址等于你的账号钥匙，不要发给别人。</div>\`;
    $('#scCopy').onclick = async () => { try { await navigator.clipboard.writeText(url); flash('地址已复制'); } catch (e) { $('#scUrl').select(); document.execCommand('copy'); flash('地址已复制'); } };
  } catch (e) { box.textContent = '快捷指令地址获取失败：' + (e.message || e); }
}
const openSet0 = $('#btnSet').onclick;
$('#btnSet').onclick = e => { openSet0 && openSet0(e); pushUI(); shortcutUI(); };
/* 每次打开都刷新订阅里的登录令牌（30 天有效），不然一个月后就收不到提醒 */
if (isCloud() && store.get('nexus.push', false) && 'Notification' in window && Notification.permission === 'granted') subscribePush().catch(e => console.warn('刷新订阅', e));
/* 没装到主屏：底部提示一次 */
if (isIOS && !standalone && !store.get('nexus.iosbarSeen', false)) $('#iosbar').classList.add('on');
$('#iosbarX').onclick = () => { $('#iosbar').classList.remove('on'); store.set('nexus.iosbarSeen', true); };
/* 点通知进来：直接打开那个任务 */
{ const tid = new URLSearchParams(location.search).get('task'); if (tid) setTimeout(() => { if (tasks.some(t => t.id === tid)) openDetail(tid); history.replaceState(null, '', location.pathname); }, 900); }
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', ev => { if (ev.data && ev.data.task && tasks.some(t => t.id === ev.data.task)) openDetail(ev.data.task); });
/* 回到前台：拉一次云端，别的设备（安卓 / Siri）记的任务马上出现 */
document.addEventListener('visibilitychange', () => { if (!document.hidden && isCloud() && typeof pullCloud === 'function') pullCloud(); });`);

fs.writeFileSync(path.join(WEB, 'index.html'), s);
for (const f of ['ring3d.js']) fs.copyFileSync(path.join(SRC, f), path.join(WEB, f));
for (const d of ['lib', 'fonts']) for (const f of fs.readdirSync(path.join(SRC, d))) { fs.mkdirSync(path.join(WEB, d), {recursive: true}); fs.copyFileSync(path.join(SRC, d, f), path.join(WEB, d, f)); }
console.log('苹果版前端已生成：', WEB);
