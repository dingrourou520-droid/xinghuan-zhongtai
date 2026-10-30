// 星环中台 · 云端解析服务
// 手机 App 把随口说的一段话 POST 到 /api/parse，这里调用智谱 GLM 拆成任务 + 工作流后返回。
// Key 只放在服务器的 .env 里，永远不进 App 安装包。零依赖，Node 18+ 直接跑：node server.js
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');

/* ---------- 读 .env ---------- */
(function loadEnv(){
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
})();
const env = process.env;
const PORT = +env.PORT || 8787;
const GLM_URL = env.GLM_URL || 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const APP_TOKEN = env.APP_TOKEN || '';                  // 设了就要求 App 带 X-App-Token，防止别人蹭你的额度

/* ---------- 双核：A 主力，B 兜底 ---------- */
const CORES = [
  {name: 'A', key: env.GLM_KEY_A, model: env.GLM_MODEL_A || 'glm-4-plus',  timeout: +env.GLM_TIMEOUT_A || 25000},
  {name: 'B', key: env.GLM_KEY_B, model: env.GLM_MODEL_B || 'glm-4-flash', timeout: +env.GLM_TIMEOUT_B || 20000}
].filter(c => c.key);
if (!CORES.length) console.warn('[warn] .env 里没有 GLM_KEY_A / GLM_KEY_B，/api/parse 将不可用');

const DOMAINS = ['ENG', 'BIZ', 'PROP', 'MISC'];

/* 模型自己算「周五」「下周一」容易错，直接给它一张未来两周的日历去查 */
function calendar(nowLocal){
  const m = String(nowLocal).match(/^(\d{4})-(\d{2})-(\d{2})/), WK = '日一二三四五六';
  const base = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : Date.now(), out = [];
  for (let i = 0; i < 14; i++) {
    const d = new Date(base + i * 864e5), tag = ['今天', '明天', '后天'][i] || '';
    out.push(`${d.toISOString().slice(0, 10)} 周${WK[d.getUTCDay()]}${tag ? '（' + tag + '）' : ''}`);
  }
  return out.join('\n');
}

function systemPrompt(nowLocal){
  const off = (String(nowLocal).match(/([+-]\d{2}:\d{2}|Z)$/) || ['+08:00'])[0];
  return `你是「星环中台」的任务拆解引擎。用户是一名同时负责工程、业务、物业三条线的管理者，事情杂、相互之间关联弱。
用户会用口语（常来自语音识别，可能有错别字、没有标点）一口气说一件或多件事。你要把它整理成结构化任务。

当前时间：${nowLocal}。所有时间都用 ${off} 时区偏移输出。
日历（换算「周几」「下周几」时必须查这张表，不要自己推算；「周五」指本周五，今天就是周五时指今天；「下周X」指下一张表里第二个周X）：
${calendar(nowLocal)}

## 规则
1. 一段话里有几件独立的事，就拆成几个 task；「带上…」「记得准备…」这类补充归到它所属的那件事，不单独成任务。
2. domain 只能是：ENG（工程：工地、施工、验收、图纸、监理、整改、消防、进度款…）、BIZ（业务：客户、合同、报价、投标、回款、采购、汇报…）、PROP（物业：业主、小区、保洁、保安、电梯、维修、投诉、巡检、物业费…）、MISC（其它）。
3. title：动宾短语，12 字左右，去掉时间词，例如「3号楼消防验收对接」。
4. people：出现的人或单位角色（张工、李总、监理、业主、财务…）。place：地点，没有就空字符串。prep：需要准备 / 携带的东西。
5. due：这件事的主时间点，ISO 8601 带时区偏移。说了日期没说钟点用 09:00；「X前 / X之前」是截止时间，取那天 17:30（若那天就是今天且已过 17:30，取今天 21:00）；完全没说时间就定为今天 18:00（已过则明天 09:00），并把 time_found 设为 false。不要输出早于当前时间的 due（除非用户明确说的是过去）。
6. steps：把这件事拆成 3~5 步工作流，按时间先后：
   - 有 people 时，第一步「联系 <具体人名> 确认 <具体事项>」；没有 people 就不要编「联系相关人员」这种空话。
   - 有 prep 时，必须有一步「准备：<逐项列出 prep>」。
   - 主步骤 main=true，就是 title 说的那件事本身（不是联系、不是准备），时间 = due，文字写清动作和地点。全任务只有一个 main。
   - 最后一步是收尾跟进（工程：整改闭环 / 资料归档；业务：发纪要 / 约定下一步；物业：回访业主 / 登记台账），在 due 之后 1 天内。
   - 准备类步骤留出提前量：隔天的事前一天 16:00 前后准备；当天的事至少提前 1 小时，但不能早于当前时间。
   - 每步文字 18 字以内，要具体，避免「处理相关事宜」这类空话。
7. remind：每步的提醒时间，主步骤提前 30 分钟，其余等于该步 due。
8. spans：从原话里**原样摘抄**的片段（必须是原文子串，用于高亮）：people / time / place / prep 四类。
9. raw：这件事对应的原话片段。

## 只输出 JSON，不要任何解释，格式：
{"tasks":[{"title":"","domain":"ENG","people":[],"place":"","prep":[],"due":"2026-01-01T09:00:00+08:00","time_found":true,
"steps":[{"t":"","due":"","remind":"","main":false}],
"spans":{"people":[],"time":[],"place":[],"prep":[]},"raw":""}]}`;
}

async function callCore(core, text, nowLocal){
  const body = {
    model: core.model, temperature: 0.2, response_format: {type: 'json_object'},
    messages: [{role: 'system', content: systemPrompt(nowLocal)}, {role: 'user', content: text}]
  };
  const r = await fetch(GLM_URL, {
    method: 'POST', signal: AbortSignal.timeout(core.timeout),
    headers: {'Authorization': 'Bearer ' + core.key, 'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`HTTP ${r.status} ${j.error ? j.error.code + ' ' + j.error.message : ''}`);
  let s = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
  s = s.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  return {data: JSON.parse(s), usage: j.usage};
}

/* 模型偶尔漏字段或给出怪值：在这里兜住，App 端拿到的永远是完整结构 */
function clean(data, text, nowMs){
  const iso = (v, fb) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : new Date(fb).toISOString(); };
  const arr = v => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : [];
  const tasks = (Array.isArray(data && data.tasks) ? data.tasks : []).map(t => {
    const due = iso(t.due, nowMs + 864e5);
    let steps = (Array.isArray(t.steps) ? t.steps : []).map(s => ({t: String(s.t || s.title || '').trim(), due: iso(s.due, due), remind: iso(s.remind || s.due, due), main: !!s.main})).filter(s => s.t);
    if (!steps.some(s => s.main)) steps.push({t: String(t.title || '').trim() || '执行', due, remind: new Date(Date.parse(due) - 18e5).toISOString(), main: true});
    // 时间线校正：只留一个主步骤，钉在 due；前面的步骤不晚于它，后面的至少晚 1 小时
    const dueMs = Date.parse(due), mi = steps.findIndex(s => s.main), H = 36e5;
    steps.forEach((s, i) => {
      if (i !== mi) s.main = false;
      let ms = Date.parse(s.due);
      if (i === mi) ms = dueMs;
      else if (i < mi) ms = Math.max(Math.min(ms, dueMs - (mi - i) * .25 * H), Math.min(nowMs + 5 * 6e4, dueMs - 6e4));
      else ms = Math.max(ms, dueMs + H);
      s.due = new Date(ms).toISOString();
      s.remind = new Date(i === mi ? ms - 18e5 : ms).toISOString();
    });
    steps.sort((a, b) => Date.parse(a.due) - Date.parse(b.due));
    const spans = t.spans || {};
    const sub = a => arr(a).filter(x => text.includes(x));        // 只保留真是原文子串的，避免高亮错位
    return {
      title: String(t.title || '').trim().slice(0, 30) || text.slice(0, 16),
      domain: DOMAINS.includes(t.domain) ? t.domain : 'MISC',
      people: arr(t.people), place: String(t.place || '').trim(), prep: arr(t.prep),
      due, timeFound: t.time_found !== false, steps,
      spans: {people: sub(spans.people), time: sub(spans.time), place: sub(spans.place), prep: sub(spans.prep)},
      raw: String(t.raw || text)
    };
  });
  if (!tasks.length) throw new Error('模型没有返回任务');
  return tasks;
}

async function parse(text, nowLocal){
  const errors = [], nowMs = Date.parse(nowLocal) || Date.now();
  for (const core of CORES) {
    const t0 = Date.now();
    try {
      const {data, usage} = await callCore(core, text, nowLocal);
      const tasks = clean(data, text, nowMs);
      console.log(`[parse] core ${core.name} ${core.model} ok ${Date.now() - t0}ms tasks=${tasks.length} tokens=${usage ? usage.total_tokens : '?'}`);
      return {tasks, core: core.name, model: core.model, ms: Date.now() - t0};
    } catch (e) {
      console.warn(`[parse] core ${core.name} ${core.model} failed: ${e.message}`);
      errors.push(`${core.name}: ${e.message}`);
    }
  }
  const err = new Error('所有核心都失败：' + errors.join(' | ')); err.status = 502; throw err;
}

/* ---------- HTTP ---------- */
function send(res, code, obj){
  res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-App-Token', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'});
  res.end(JSON.stringify(obj));
}
function readBody(req){
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > 64 * 1024) { no(Object.assign(new Error('内容太长'), {status: 413})); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { no(Object.assign(new Error('JSON 格式错误'), {status: 400})); } });
    req.on('error', no);
  });
}

/* ---------- 版本发布：电脑端 PUT 新 APK → 写进网站的 /nexus 目录；App 端 GET 查最新版 ---------- */
const crypto = require('crypto');
const SITE_DIR = env.NEXUS_SITE_DIR || '';             // 网站里的 nexus 目录，安装脚本自动写入
const RELEASE_TOKEN = env.RELEASE_TOKEN || '';         // 发布口令，只放在电脑和服务器上，不进 App
const MAX_APK = 80 * 1024 * 1024;
function readRaw(req, max){
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > max) { no(Object.assign(new Error('文件太大'), {status: 413})); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', no);
  });
}
function readVersion(){
  try { return JSON.parse(fs.readFileSync(path.join(SITE_DIR, 'version.json'), 'utf8')); } catch (e) { return null; }
}
async function release(req, q){
  if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) throw Object.assign(new Error('发布口令不对'), {status: 401});
  if (!SITE_DIR || !fs.existsSync(SITE_DIR)) throw Object.assign(new Error('服务器没配置 NEXUS_SITE_DIR'), {status: 500});
  const version = String(q.get('version') || ''), code = parseInt(q.get('code'), 10);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !(code > 0)) throw Object.assign(new Error('version / code 不合法'), {status: 400});
  const cur = readVersion();
  if (cur && cur.code >= code) throw Object.assign(new Error(`线上已是 v${cur.version}（${cur.code}），新版本号必须更大`), {status: 409});
  const apk = await readRaw(req, MAX_APK);
  if (apk.length < 1024 || apk.readUInt32LE(0) !== 0x04034b50) throw Object.assign(new Error('上传的不是 APK'), {status: 400});
  const sha256 = crypto.createHash('sha256').update(apk).digest('hex');
  const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const meta = {version, code, size: apk.length, sha256, date, notes: String(q.get('notes') || '').slice(0, 1000), url: 'nexus-ring.apk'};
  const live = path.join(SITE_DIR, 'nexus-ring.apk');
  if (fs.existsSync(live) && cur) fs.copyFileSync(live, path.join(SITE_DIR, `nexus-ring-${cur.version}.apk`));   // 留一份上个版本，出问题可回退
  fs.writeFileSync(live + '.tmp', apk); fs.renameSync(live + '.tmp', live);                                       // 先写临时文件再改名，下载中途不会拿到半个包
  fs.writeFileSync(path.join(SITE_DIR, 'version.json.tmp'), JSON.stringify(meta)); fs.renameSync(path.join(SITE_DIR, 'version.json.tmp'), path.join(SITE_DIR, 'version.json'));
  console.log(`[release] v${version} (${code}) ${apk.length}B sha256=${sha256.slice(0, 12)}`);
  return meta;
}

http.createServer(async (req, res) => {
  const [url, qs] = req.url.split('?');
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (url === '/api/version') return send(res, 200, readVersion() || {});
  if (url === '/api/release' && req.method === 'PUT') {
    try { return send(res, 200, await release(req, new URLSearchParams(qs || ''))); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/health') return send(res, 200, {ok: true, auth: !APP_TOKEN || req.headers['x-app-token'] === APP_TOKEN, cores: CORES.map(c => ({name: c.name, model: c.model}))});
  if (url === '/api/parse' && req.method === 'POST') {
    if (APP_TOKEN && req.headers['x-app-token'] !== APP_TOKEN) return send(res, 401, {error: '口令不对'});
    try {
      const b = await readBody(req), text = String(b.text || '').trim();
      if (!text) return send(res, 400, {error: 'text 为空'});
      return send(res, 200, await parse(text.slice(0, 2000), String(b.now || new Date().toISOString())));
    } catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  send(res, 404, {error: 'not found'});
}).listen(PORT, '0.0.0.0', () => console.log(`星环中台解析服务已启动 :${PORT} · 核心 ${CORES.map(c => c.name + '=' + c.model).join(' / ') || '无'}`));
