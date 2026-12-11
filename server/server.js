// 星环 · 云端解析服务
// 手机 App 把随口说的一段话 POST 到 /api/parse，这里调用智谱 GLM 拆成任务 + 工作流后返回。
// Key 只放在服务器的 .env 里，永远不进 App 安装包。零依赖，Node 18+ 直接跑：node server.js
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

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
const AMAP_KEY = env.AMAP_KEY || '';                    // 高德 Web 服务 Key（可选）：地点提醒的地名转经纬度。没有就只支持到现场取当前位置
const AMAP_SECRET = env.AMAP_SECRET || '';              // 高德私钥（可选）：Key 开了「数字签名」就必须配，服务端自动加签
const AMAP_JS_KEY = env.AMAP_JS_KEY || '';              // 高德 Web端(JS API) Key（可选）：给前端画「点地图选地点」的地图用
const AMAP_JS_CODE = env.AMAP_JS_CODE || '';            // JS API 安全密钥（配合 JS Key，网页端公开属正常设计）

/* ---------- 多用户：账号、令牌、按用户隔离的数据 ---------- */
const DATA_DIR = env.DATA_DIR || path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
const TOKEN_TTL = (+env.TOKEN_TTL_DAYS || 30) * 864e5;   // 登录令牌有效期：30 天
const USER_DAILY_LIMIT = +env.USER_DAILY_LIMIT || 0;     // 每用户每天解析次数上限，0 = 不限
const MAX_TASKS = +env.MAX_TASKS || 2000;                // 单用户最多存多少条任务

function ensureDir(){ try { fs.mkdirSync(DATA_DIR, {recursive: true}); } catch(e){} }
ensureDir();

/* 签名密钥：优先 .env 的 AUTH_SECRET，没有就落盘生成一份（重启后老令牌仍然有效） */
const AUTH_SECRET = (() => {
  if (env.AUTH_SECRET) return env.AUTH_SECRET;
  try { if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch(e){}
  const s = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(SECRET_FILE, s, {mode: 0o600}); } catch(e){}
  return s;
})();

/* 用户表：{users:[{id,username,passHash,salt,created,usage:{day,n}}]} */
function loadUsers(){
  try { const u = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); return Array.isArray(u.users) ? u : {users: []}; }
  catch(e){ return {users: []}; }
}
let USERS = loadUsers(), USERS_DIRTY = false;
function saveUsers(){
  if (!USERS_DIRTY) return;
  USERS_DIRTY = false;
  const tmp = USERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(USERS, null, 1));
  fs.renameSync(tmp, USERS_FILE);
  try { fs.chmodSync(USERS_FILE, 0o600); } catch(e){}
}
setInterval(saveUsers, 5000).unref?.();
process.on('exit', saveUsers);

/* 密码：scrypt 加盐，永不存明文 */
function hashPass(pw, salt){
  return crypto.scryptSync(String(pw), salt, 32, {N: 16384, r: 8, p: 1}).toString('hex');
}
function validPass(pw, salt, want){
  const got = Buffer.from(hashPass(pw, salt), 'hex');
  const exp = Buffer.from(String(want || ''), 'hex');
  return got.length === exp.length && crypto.timingSafeEqual(got, exp);
}
/* 用户名：3~20 位，中英文数字加 . _ -，不能是纯数字（避免和 uid 混淆） */
const NAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9][\u4e00-\u9fa5A-Za-z0-9._-]{2,19}$/;
const findUser = name => USERS.users.find(u => u.username.toLowerCase() === String(name || '').toLowerCase());

/* 令牌：base64(payload).hmac，无状态，服务重启后依然有效 */
function signToken(payload){
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifyToken(tok){
  if (!tok || typeof tok !== 'string') return null;
  const parts = tok.split('.');
  if (parts.length !== 2) return null;
  const body = parts[0], sig = parts[1];
  const exp = crypto.createHmac('sha256', AUTH_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(exp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!p.uid || !p.exp || Date.now() > p.exp) return null;
    const u = USERS.users.find(x => x.id === p.uid);
    return u || null;
  } catch(e){ return null; }
}
function issueToken(u){
  return signToken({uid: u.id, name: u.username, exp: Date.now() + TOKEN_TTL});
}

/* 从请求里取登录用户：优先 Authorization: Bearer，其次 X-Auth-Token，最后 X-App-Token（原生悬浮球只带这一个头） */
function authOf(req){
  const h = req.headers || {};
  let t = '';
  const auth = String(h['authorization'] || '');
  if (/^bearer\s+/i.test(auth)) t = auth.replace(/^bearer\s+/i, '').trim();
  if (!t) t = String(h['x-auth-token'] || '').trim();
  if (!t) t = String(h['x-app-token'] || '').trim();
  return t ? verifyToken(t) : null;
}

/* 每个用户一份数据文件，互不可见 */
function userFile(uid){ return path.join(DATA_DIR, 'u_' + uid + '.json'); }
function readUserData(u){
  try {
    const d = JSON.parse(fs.readFileSync(userFile(u.id), 'utf8'));
    return {tasks: Array.isArray(d.tasks) ? d.tasks : [], deleted: Array.isArray(d.deleted) ? d.deleted : [], updated: d.updated || 0};
  } catch(e){ return {tasks: [], deleted: [], updated: 0}; }
}
function writeUserData(u, tasks, deleted){
  const d = {tasks: Array.isArray(tasks) ? tasks : [], deleted: Array.isArray(deleted) ? deleted : [], updated: Date.now()};
  const f = userFile(u.id), tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d));
  fs.renameSync(tmp, f);
  try { fs.chmodSync(f, 0o600); } catch(e){}
  return d;
}

/* 注册 / 登录的频率限制：只统计失败次数，且按「用户名+IP」而不是只按 IP
   —— 办公室/家庭一个出口 IP 后面有多个人，不能让正常的人被连累 */
const RATE = new Map();
function rateKey(ip, name){ return String(ip || '') + '|' + String(name || '').toLowerCase(); }
function rateCheck(ip, name){
  const now = Date.now(), k = rateKey(ip, name);
  const rec = RATE.get(k);
  if (!rec || now - rec.t > 600000){ RATE.set(k, {n: 0, t: now}); return true; }   // 10 分钟窗口
  return rec.n < 20;                                                                // 同一账号同 IP 失败 20 次才锁
}
function rateFail(ip, name){
  const now = Date.now(), k = rateKey(ip, name);
  const rec = RATE.get(k) || {n: 0, t: now};
  if (now - rec.t > 600000){ rec.n = 0; rec.t = now; }
  rec.n++; RATE.set(k, rec);
  if (RATE.size > 5000) for (const [x, v] of RATE) if (now - v.t > 600000) RATE.delete(x);
}

/* ---------- 双核：A 主力，B 兜底 ---------- */
const CORES = [
  {name: 'A', key: env.GLM_KEY_A, model: env.GLM_MODEL_A || 'glm-4-plus',  timeout: +env.GLM_TIMEOUT_A || 25000},
  {name: 'B', key: env.GLM_KEY_B, model: env.GLM_MODEL_B || 'glm-4-flash', timeout: +env.GLM_TIMEOUT_B || 30000}
].filter(c => c.key);
if (!CORES.length) console.warn('[warn] .env 里没有 GLM_KEY_A / GLM_KEY_B，/api/parse 将不可用');

const REV = require('crypto').createHash('sha256').update(fs.readFileSync(__filename)).digest('hex').slice(0, 12);   // 当前代码版本，自更新后用来核对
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

function systemPrompt(nowLocal, adjust){
  const off = (String(nowLocal).match(/([+-]\d{2}:\d{2}|Z)$/) || ['+08:00'])[0];
  const adjustBlock = adjust ? `
## 情况调整模式
用户消息里有两段：「原任务」是这条任务的全部已有信息（可能含多次补充），「情况更新」是刚发生的最新变化。
你要输出**调整后的完整任务规划**（仍然只放 1 个主任务）：
- 以新情况为准：时间变了按新时间重排所有受影响的步骤；地点 / 人员 / 准备物变了要更新进对应字段和步骤。
- 已明确办结的事（如「已经联系过了」）对应步骤给 done 提示——但 steps 里没有 done 字段，就把该步骤文字改成「已完成：…」并保持时间不变。
- 没受影响的部分保持原规划，不要无中生有加新步骤，也不要丢掉仍然有效的准备 / 联系类步骤。
` : '';
  return `你是「星环」的任务拆解引擎。用户是一名同时负责工程、业务、物业三条线的管理者，事情杂、相互之间关联弱。
用户会用口语（常来自语音识别，可能有错别字、没有标点）说一段话。你要把**这一段话整理成一个主任务**（tasks 数组里只放 1 个元素）。

当前时间：${nowLocal}。所有时间都用 ${off} 时区偏移输出。
日历（换算「周几」「下周几」时必须查这张表，不要自己推算；「周五」指本周五，今天就是周五时指今天；「下周X」指下一张表里第二个周X）：
${calendar(nowLocal)}

## 规则${adjustBlock}
1. 一段话只出一个主任务，不要拆成多个 task：
   - 简单的事（一次见面、一个电话、一次验收、一份报价…，几步就能做完）：直接给 steps（3~5 步工作流），不要 subs。
   - 复杂的事：一件事本身就包含几块相对独立、各有负责人或时间点的工作（如「组织消防演练」→ 方案与通知 / 物资与人员 / 现场演练 / 总结归档；「小区外墙翻新」→ 报价比选 / 业主公示 / 施工监管 / 验收结算），或者用户一口气说了几件事。
     满足任意一条就**必须**拆 subs：① 从开始到完成跨 3 天以上；② 要协调 2 方以上的人 / 单位且各自要做的事不同；③ 包含筹备、执行、收尾这类明显阶段；④ 用户一口气说了 2 件以上的事。拆法：拆成 2~5 个子任务放进 subs，每个子任务**只有** title / domain / due / steps（2~4 步）四个字段，人员、地点、准备物都汇总写在主任务上；此时主任务的 steps 留空数组，主任务 title 概括整体（如「3号楼整改与报价跟进」），due 取所有子任务里最晚的。
   - 「带上…」「记得准备…」这类补充归到它所属的那块，不单独成子任务。能用步骤说清的就不要硬拆子任务。
2. domain 只能是：ENG（工程：工地、施工、验收、图纸、监理、整改、消防、进度款…）、BIZ（业务：客户、合同、报价、投标、回款、采购、汇报…）、PROP（物业：业主、小区、保洁、保安、电梯、维修、投诉、巡检、物业费…）、MISC（其它）。
3. title：动宾短语，12 字左右，去掉时间词，例如「3号楼消防验收对接」。
4. people：出现的人或单位角色（张工、李总、监理、业主、财务…）。place：地点，没有就空字符串。prep：需要准备 / 携带的东西。
5. due：这件事的主时间点，ISO 8601 带时区偏移。说了日期没说钟点用 09:00；「X前 / X之前」是截止时间，取那天 17:30（若那天就是今天且已过 17:30，取今天 21:00）；完全没说时间就定为今天 18:00（已过则明天 09:00），并把 time_found 设为 false。不要输出早于当前时间的 due（除非用户明确说的是过去）。
6. steps（主任务或每个子任务各自的）：按时间先后：
   - 有 people 时，第一步「联系 <具体人名> 确认 <具体事项>」；没有 people 就不要编「联系相关人员」这种空话。
   - 有 prep 时，必须有一步「准备：<逐项列出 prep>」。
   - 主步骤 main=true，就是 title 说的那件事本身（不是联系、不是准备），时间 = due，文字写清动作和地点。每个 steps 列表里只有一个 main。
   - 最后一步是收尾跟进（工程：整改闭环 / 资料归档；业务：发纪要 / 约定下一步；物业：回访业主 / 登记台账），在 due 之后 1 天内。
   - 准备类步骤留出提前量：隔天的事前一天 16:00 前后准备；当天的事至少提前 1 小时，但不能早于当前时间。
   - 每步文字 18 字以内，要具体，避免「处理相关事宜」这类空话。
7. 提醒时间由系统自动计算，不用输出。
8. spans：从原话里**原样摘抄**的片段（必须是原文子串，用于高亮）：people / time / place / prep 四类。
9. raw：整段原话。
10. 周期性任务：用户说了「每天」「每周X」「每月X号」「每N天」这类会重复的事，输出 repeat 字段：{"unit":"day|week|month","n":<间隔数,默认1>,"on":<day时null; week时1-7周一到周日; month时1-31几号>}。一次性的事（即使说了"下周五"）不输出 repeat 字段。
11. 输出前自检：JSON 必须合法，括号配对，数组元素之间有逗号，最后不要多余的括号。

## 只输出 JSON，不要任何解释，格式：
{"tasks":[{"title":"","domain":"ENG","people":[],"place":"","prep":[],"due":"2026-01-01T09:00:00+08:00","time_found":true,
"steps":[{"t":"","due":"","main":false}],
"subs":[{"title":"","domain":"ENG","due":"","steps":[{"t":"","due":"","main":false}]}],
"spans":{"people":[],"time":[],"place":[],"prep":[]},"raw":"",
"repeat":{"unit":"week","n":1,"on":3}}]}`;
}

async function callCore(core, text, nowLocal, adjust){
  const body = {
    model: core.model, temperature: 0.1, response_format: {type: 'json_object'},
    messages: [{role: 'system', content: systemPrompt(nowLocal, adjust)}, {role: 'user', content: text}]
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
  return {data: parseJSON(s), usage: j.usage};
}
/* 模型偶尔在 JSON 后面多吐一段：取第一个括号配平的对象 */
function parseJSON(s){
  try { return JSON.parse(s); } catch (e) {
    const b = s.indexOf('{'); let depth = 0, str = false, esc = false;
    for (let i = b; b >= 0 && i < s.length; i++) {
      const c = s[i];
      if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
      if (c === '"') str = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return JSON.parse(s.slice(b, i + 1));
    }
    throw e;
  }
}

/* 时间线校正：只留一个主步骤，钉在 due；前面的步骤不晚于它，后面的至少晚 1 小时；主步骤提前 1 小时提醒 */
function fixSteps(list, due, title, nowMs){
  const iso = (v, fb) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : fb; };
  const steps = (Array.isArray(list) ? list : []).map(s => ({t: String(s.t || s.title || '').trim(), due: iso(s.due, due), main: !!s.main})).filter(s => s.t);
  if (!steps.some(s => s.main)) steps.push({t: title.trim() || '执行', due, main: true});
  const dueMs = Date.parse(due), mi = steps.findIndex(s => s.main), H = 36e5;
  steps.forEach((s, i) => {
    if (i !== mi) s.main = false;
    let ms = Date.parse(s.due);
    if (i === mi) ms = dueMs;
    else if (i < mi) ms = Math.max(Math.min(ms, dueMs - (mi - i) * .25 * H), Math.min(nowMs + 5 * 6e4, dueMs - 6e4));
    else ms = Math.max(ms, dueMs + H);
    s.due = new Date(ms).toISOString();
    s.remind = new Date(i === mi ? ms - H : ms).toISOString();
  });
  return steps;
}

/* 主任务归属：模型给了就用；给的是 MISC 而子任务大多属于某条线，就跟子任务走 */
function domainOf(t, subs){
  const own = DOMAINS.includes(t.domain) ? t.domain : 'MISC', cnt = {};
  if (own !== 'MISC') return own;
  subs.forEach(u => { if (DOMAINS.includes(u.domain) && u.domain !== 'MISC') cnt[u.domain] = (cnt[u.domain] || 0) + 1; });
  return Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || 'MISC';
}

/* 模型偶尔漏字段或给出怪值：在这里兜住，App 端拿到的永远是完整结构 */
function clean(data, text, nowMs){
  const iso = (v, fb) => { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : new Date(fb).toISOString(); };
  const arr = v => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : [];
  const tasks = (Array.isArray(data && data.tasks) ? data.tasks : []).map(t => {
    // 复杂任务：子任务各自校正时间线，步骤带 sub 拍平；主任务 due = 最晚的子任务
    const subs = (Array.isArray(t.subs) ? t.subs : []).filter(u => u && String(u.title || '').trim());
    let due = iso(t.due, nowMs + 864e5), steps;
    if (subs.length >= 2) {
      steps = subs.flatMap(u => { const ud = iso(u.due, due), title = String(u.title).trim().slice(0, 30);
        return fixSteps(u.steps, ud, title, nowMs).map(s => ({...s, sub: title})); });
      due = new Date(Math.max(...subs.map(u => Date.parse(iso(u.due, due))))).toISOString();
    } else {
      const only = subs[0] || t;
      steps = fixSteps((Array.isArray(t.steps) && t.steps.length) ? t.steps : only.steps, due, String(t.title || only.title || ''), nowMs);
    }
    steps.sort((a, b) => Date.parse(a.due) - Date.parse(b.due));
    const spans = t.spans || {};
    const sub = a => arr(a).filter(x => text.includes(x));        // 只保留真是原文子串的，避免高亮错位
    /* 周期字段：只接受合法的 day/week/month + 合法 on */
    let repeat = null;
    const ru = String(t.repeat && t.repeat.unit || ''), rn = parseInt(t.repeat && t.repeat.n, 10) || 1;
    if (ru === 'day' && rn >= 1 && rn <= 90) repeat = {unit: 'day', n: rn};
    else if (ru === 'week' && rn >= 1 && rn <= 26) {
      const on = parseInt(t.repeat.on, 10);
      repeat = {unit: 'week', n: rn, on: on >= 1 && on <= 7 ? on : null};
    }
    else if (ru === 'month' && rn >= 1 && rn <= 12) {
      const on = parseInt(t.repeat.on, 10);
      repeat = {unit: 'month', n: rn, on: on >= 1 && on <= 31 ? on : null};
    }
    return {
      title: String(t.title || '').trim().slice(0, 30) || text.slice(0, 16),
      domain: domainOf(t, subs),
      people: arr(t.people), place: (Array.isArray(t.place) ? arr(t.place)[0] || '' : String(t.place || '')).trim(), prep: arr(t.prep),
      due, timeFound: t.time_found !== false, steps, repeat,
      spans: {people: sub(spans.people), time: sub(spans.time), place: sub(spans.place), prep: sub(spans.prep)},
      raw: String(t.raw || text)
    };
  });
  if (!tasks.length) throw new Error('模型没有返回任务');
  // 模型偶尔不听话拆成多个 task：App 端会把它们并成一个主任务的子任务
  return tasks;
}

async function parse(text, nowLocal, adjust){
  const errors = [], nowMs = Date.parse(nowLocal) || Date.now();
  for (const core of CORES) {
    const t0 = Date.now();
    try {
      const {data, usage} = await callCore(core, text, nowLocal, adjust);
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

/* ---------- 指挥台：悬浮窗从「记新事」升级成「什么都能说」 ----------
   一句话进来，先判断是「记新事」还是「指挥现有任务」还是「问情况」：
   · new   → 客户端走原来的 /api/parse 登记链路（新任务登记体验一行不变）
   · plan  → 生成操作计划（shift/move/complete/drop），暂存等用户确认，确认后才动数据
   · reply → 任务相关的提问/总结，直接给答案 */
const PLANS = new Map();                                  // planId → {uid, actions, exp}，10 分钟内有效

/* 给模型看的任务清单：只给未完成的，压缩到关键字段 */
function taskBrief(tasks, nowMs){
  const iso = ms => new Date(Number(ms) || nowMs).toISOString();
  return tasks.filter(t => !(Array.isArray(t.steps) && t.steps.length) || !t.steps.every(s => s.done)).map(t => ({
    id: t.id, title: t.title, due: iso(t.due),
    overdue: (Number(t.due) || 0) < nowMs,
    progress: (t.steps ? t.steps.filter(s => s.done).length : 0) + '/' + (t.steps ? t.steps.length : 0),
    place: t.place || '', people: Array.isArray(t.people) ? t.people : [], repeat: t.repeat || null
  }));
}
function commandPrompt(nowLocal, brief){
  return `你是「星环」的指挥中心。用户在悬浮窗里说一句话，判断意图：
- new：记录一件新的事（要去做的事，当前任务列表里没有的）
- plan：指挥/调整任务列表里【已有】的任务（推迟、改期、完成、取消）
- reply：询问/总结任务情况，直接回答，不产生操作

## 用户的当前任务列表（JSON）：
${JSON.stringify(brief)}

## 当前时间：${nowLocal}
## 未来两周日历：
${calendar(nowLocal)}

## 规则：
1. 用户的话只有明确指向列表中的任务（标题、人名、地点对得上）才输出 plan；拿不准就输出 new——宁可登记成新任务，也不能乱动已有任务。
2. plan 的 actions 只能是这四种（id 必须取自上面列表）：
   - {"id":"","act":"shift","arg":"<天数，整数，可负>"}   整体推迟/提前 N 天
   - {"id":"","act":"move","arg":"<ISO时间>"}            挪到具体时间；没说几点就沿用原任务的钟点
   - {"id":"","act":"complete","arg":""}                 标记完成
   - {"id":"","act":"drop","arg":""}                     取消这个任务
3. 用户说「这周太满」「不重要的推到下周」这类模糊标准，由你根据标题判断哪些符合，全选出来。
4. summary 用一句话说清这次操作会干什么（30 字内）。
5. reply 的 answer 控制在 200 字内，直接、具体，可引用任务标题。

## 只输出 JSON：
{"kind":"new"} 或 {"kind":"reply","answer":""} 或 {"kind":"plan","summary":"","actions":[{"id":"","act":"","arg":""}]}`;
}
async function classify(text, nowLocal, tasks){
  const nowMs = Date.parse(nowLocal) || Date.now();
  const errors = [];
  for (const core of CORES) {
    try {
      const body = {model: core.model, temperature: 0.1, response_format: {type: 'json_object'},
        messages: [{role: 'system', content: commandPrompt(nowLocal, taskBrief(tasks, nowMs))}, {role: 'user', content: text}]};
      const r = await fetch(GLM_URL, {method: 'POST', signal: AbortSignal.timeout(core.timeout + 15000),
        headers: {'Authorization': 'Bearer ' + core.key, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error('HTTP ' + r.status);
      let s = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      return parseJSON(s.replace(/^```(?:json)?\s*|\s*```$/g, '').trim());
    } catch (e) { errors.push(`${core.name}: ${e.message}`); }
  }
  const err = new Error('模型暂时都调不通：' + errors.join(' | ')); err.status = 502; throw err;
}
/* 模型输出的计划先过一遍安检：id 必须存在、动作必须认识、参数必须合法，最多 20 条 */
const ACTS = {shift: 'shift', move: 'move', complete: 'complete', done: 'complete', finish: 'complete', drop: 'drop', delete: 'drop', cancel: 'drop'};
function sanitizePlan(c, tasks){
  const byId = new Map(tasks.map(t => [t.id, t])), out = [];
  for (const a of (Array.isArray(c.actions) ? c.actions : []).slice(0, 20)) {
    const t = byId.get(String(a.id || ''));
    const act = ACTS[String(a.act || '').toLowerCase()];
    if (!t || !act) continue;
    let arg = '';
    if (act === 'shift') { const d = Math.round(+a.arg); if (!Number.isFinite(d) || !d || Math.abs(d) > 365) continue; arg = String(d); }
    if (act === 'move') { const ms = Date.parse(String(a.arg || '')); if (!Number.isFinite(ms) || ms < Date.now() - 864e5 || ms > Date.now() + 400 * 864e5) continue; arg = new Date(ms).toISOString(); }
    out.push({id: t.id, act, arg});
  }
  return out;
}
/* 把任务整体平移 ms 毫秒（due + 未完成步骤的时间/提醒一起动） */
function shiftTask(t, ms){
  t.due = (Number(t.due) || Date.now()) + ms;
  (t.steps || []).forEach(s => { if (!s.done) { s.due = (Number(s.due) || 0) + ms; s.remind = (Number(s.remind) || 0) + ms; s.notified = false; s.nagged = false; } });
}
/* 周期任务生成下一期（与 App 端同一套日期算法：day/week/month 平移 + 对齐） */
function nextDueSrv(t, nowMs){
  const r = t.repeat, DAY = 864e5;
  const advance = d => {
    if (r.unit === 'day') return d + r.n * DAY;
    if (r.unit === 'week') { let x = d + r.n * 7 * DAY; if (r.on) { const w = new Date(x).getUTCDay() || 7; x += ((r.on - w + 7) % 7) * DAY; } return x; }
    const dt = new Date(d), day = r.on || dt.getDate();
    const nm = new Date(dt.getUTCFullYear(), dt.getUTCMonth() + r.n, 1);
    const last = new Date(nm.getUTCFullYear(), nm.getUTCMonth() + 1, 0).getDate();
    return Date.UTC(nm.getUTCFullYear(), nm.getUTCMonth(), Math.min(day, last), dt.getUTCHours(), dt.getUTCMinutes());
  };
  let due = Number(t.due) || nowMs, guard = 0;
  while (due < nowMs && guard++ < 400) due = advance(due);
  return guard >= 400 ? advance(nowMs) : due;
}
/* 计划预览：不动数据，把每条动作翻译成人话（悬浮窗里逐条展示，用户确认才执行） */
function applyPreview(tasks, actions){
  const nowMs = Date.now(), DAY = 864e5, out = [];
  const zh = ms => { const d = new Date(Number(ms)); return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  for (const a of actions) {
    const t = tasks.find(x => x.id === a.id);
    if (!t) { out.push('？任务不在了：' + a.id); continue; }
    if (a.act === 'complete') out.push(`✓ 完成「${t.title}」${t.repeat ? '（周期：完成后自动生成下一期）' : ''}`);
    else if (a.act === 'drop') out.push(`✗ 取消「${t.title}」`);
    else if (a.act === 'shift') out.push(`→「${t.title}」延后 ${a.arg} 天（${zh((Number(t.due) || nowMs) + (+a.arg) * DAY)}）`);
    else if (a.act === 'move') out.push(`→「${t.title}」改到 ${zh(Date.parse(a.arg))}`);
  }
  return out;
}
/* 执行计划：改的是云端数据（与 App 同一份），App 下次 pull 会拿到一样的结果 */
function applyPlan(d, actions){
  const nowMs = Date.now(), out = [];
  const fmt = ms => new Date(Number(ms)).toISOString();
  for (const a of actions) {
    const t = d.tasks.find(x => x.id === a.id);
    if (!t) { out.push('任务不在了：' + a.id); continue; }
    if (a.act === 'complete') {
      (t.steps || []).forEach(s => s.done = true);
      out.push(`✓「${t.title}」标记完成`);
      if (t.repeat && /^(day|week|month)$/.test(t.repeat.unit)) {                    // 周期任务：完成即生成下一期
        const nd = nextDueSrv(t, nowMs), shift = nd - (Number(t.due) || nowMs);
        const nt = JSON.parse(JSON.stringify({title: t.title, domain: t.domain, people: t.people, place: t.place,
          prep: t.prep, due: nd, steps: t.steps, raw: t.raw, repeat: t.repeat}));
        nt.id = 'T' + nowMs.toString(36) + Math.random().toString(36).slice(2, 5);
        nt.created = nowMs;
        nt.steps = (nt.steps || []).map(s => ({...s, done: false, notified: false, nagged: false,
          due: (Number(s.due) || 0) + shift, remind: (Number(s.remind) || 0) + shift}));
        d.tasks.push(nt);
        out.push(`↻ 已生成下一期：${fmt(nt.due).slice(0, 16)}`);
      }
    } else if (a.act === 'drop') {
      d.deleted = (d.deleted || []).concat([t.id]);
      out.push(`✗「${t.title}」已取消`);
    } else if (a.act === 'shift') {
      shiftTask(t, +a.arg * 864e5);
      out.push(`→「${t.title}」延后 ${a.arg} 天：${fmt(t.due).slice(0, 16)}`);
    } else if (a.act === 'move') {
      shiftTask(t, Date.parse(a.arg) - (Number(t.due) || nowMs));
      out.push(`→「${t.title}」改到 ${fmt(t.due).slice(0, 16)}`);
    }
  }
  return out;
}

/* ---------- HTTP ---------- */
function send(res, code, obj){
  res.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-App-Token, X-Auth-Token, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS'});
  res.end(JSON.stringify(obj));
}
function readBody(req, max){
  const limit = max || 64 * 1024;
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { no(Object.assign(new Error('内容太长'), {status: 413})); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { no(Object.assign(new Error('JSON 格式错误'), {status: 400})); } });
    req.on('error', no);
  });
}

/* ---------- 版本发布：电脑端 PUT 新 APK → 写进网站的 /nexus 目录；App 端 GET 查最新版 ---------- */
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

/* ---------- 服务端自更新：电脑端 PUT 新的 server.js → 语法检查 → 备份旧版 → 替换 → 退出由 systemd 拉起 ---------- */
async function serverRelease(req){
  if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) throw Object.assign(new Error('发布口令不对'), {status: 401});
  const code = await readRaw(req, 1024 * 1024);
  if (code.length < 1000 || !code.toString('utf8').includes('星环')) throw Object.assign(new Error('上传的不是 server.js'), {status: 400});
  const me = __filename, next = me.replace(/\.js$/, '') + '.next.js';   // node --check 只认 .js 结尾
  fs.writeFileSync(next, code);
  try { require('child_process').execFileSync(process.execPath, ['--check', next], {stdio: 'pipe'}); }
  catch (e) { fs.unlinkSync(next); throw Object.assign(new Error('语法检查没通过：' + String(e.stderr || e.message).slice(0, 300)), {status: 400}); }
  fs.copyFileSync(me, me + '.bak');                     // 出问题可以在服务器上 mv server.js.bak server.js 回退
  fs.renameSync(next, me);
  const sha256 = crypto.createHash('sha256').update(code).digest('hex');
  console.log(`[server-release] ${code.length}B sha256=${sha256.slice(0, 12)}，即将重启`);
  setTimeout(() => process.exit(0), 300);               // systemd Restart=always 会用新代码拉起
  return {ok: true, size: code.length, sha256};
}

/* ---------- 远程改 .env：电脑端 PUT {"AMAP_KEY":"..."}（只收白名单键）→ 备份 → 合并写入 → 重启生效 ----------
   以后换高德 Key、调限额都不用登录服务器：node deploy/set-env.js AMAP_KEY=xxx AMAP_SECRET=yyy */
const ENV_KEYS = ['AMAP_KEY', 'AMAP_SECRET', 'AMAP_JS_KEY', 'AMAP_JS_CODE'];
async function envRelease(req){
  if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) throw Object.assign(new Error('发布口令不对'), {status: 401});
  const b = await readBody(req);
  const upd = {};
  for (const k of ENV_KEYS) if (Object.prototype.hasOwnProperty.call(b, k)) upd[k] = String(b[k]).trim().slice(0, 200);
  if (!Object.keys(upd).length) throw Object.assign(new Error('没有可更新的键（只支持：' + ENV_KEYS.join('、') + '）'), {status: 400});
  const f = path.join(__dirname, '.env');
  let lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/) : [];
  if (fs.existsSync(f)) fs.copyFileSync(f, f + '.bak');                       // 出问题可在服务器上 mv .env.bak .env 回退
  for (const [k, v] of Object.entries(upd)) {
    const re = new RegExp('^\\s*#?\\s*' + k + '\\s*=');                        // 顺带把注释掉的示例行替换成生效行
    const i = lines.findIndex(l => re.test(l));
    if (i >= 0) lines[i] = k + '=' + v; else lines.push(k + '=' + v);
  }
  lines = lines.filter((l, i) => !(l === '' && lines[i - 1] === ''));          // 别堆空行
  fs.writeFileSync(f, lines.join('\n').replace(/\s+$/, '\n'), {mode: 0o600});
  console.log('[env-release] 更新了 ' + Object.keys(upd).join(',') + '，即将重启');
  setTimeout(() => process.exit(0), 300);               // 重启后 loadEnv 读到新值
  return {ok: true, updated: Object.keys(upd)};
}

/* ---------- 账号相关接口 ---------- */
function clientIp(req){ return String((req.socket && req.socket.remoteAddress) || 'unknown').replace(/^::ffff:/, ''); }
function publicUser(u){ return {id: u.id, name: u.username, realName: u.realName || '', phone: u.phone || '', created: u.created, limit: USER_DAILY_LIMIT}; }

/* ---------- 个人信息：姓名（全站唯一、不能有空格，派协助时按姓名找人）+ 手机号 ---------- */
const PNAME_RE = /^[一-龥A-Za-z0-9·._-]{2,20}$/;
const PHONE_RE = /^1[3-9]\d{9}$/;
const findByReal = n => USERS.users.find(u => u.realName && u.realName.toLowerCase() === String(n || '').toLowerCase());
const displayName = u => u.realName || u.username;
const httpErr = (status, msg) => Object.assign(new Error(msg), {status});
async function apiProfile(req, u){
  const b = await readBody(req);
  const name = String(b.realName == null ? '' : b.realName), phone = String(b.phone == null ? '' : b.phone).replace(/[-\s]/g, '');
  if (!name) throw httpErr(400, '姓名不能为空');
  if (/\s/.test(name)) throw httpErr(400, '姓名里不能有空格');
  if (!PNAME_RE.test(name)) throw httpErr(400, '姓名 2~20 个字，只能用中文、字母、数字或 · . _ -');
  if (!PHONE_RE.test(phone)) throw httpErr(400, '手机号要 11 位，1 开头');
  const other = findByReal(name);
  if (other && other.id !== u.id) throw httpErr(409, `「${name}」已经被别人用了，换一个（比如加上部门或数字）`);
  const renamed = u.realName && u.realName !== name;
  u.realName = name; u.phone = phone; USERS_DIRTY = true; saveUsers();
  if (renamed) {                                         // 改了名：协助记录里的显示名一起改
    let n = 0; for (const a of ASSISTS) { if (a.from === u.id) { a.fromName = name; n++; } if (a.to === u.id) { a.toName = name; n++; } }
    if (n) saveAssists();
  }
  console.log(`[profile] ${u.username} → ${name}`);
  return {user: publicUser(u)};
}

/* ---------- 协助任务：把子任务派给别人，对方接受 / 拒绝；接受后在对方那里生成一条任务，完成进度自动回传 ----------
   记录：{id, from, fromName, to, toName, taskId, taskTitle, sub, domain, note, steps:[{t,due,done}], status, reason, created, updated}
   status：pending 等回复 · accepted 已接受 · rejected 已拒绝 · done 已完成 · cancelled 已撤回 */
const ASSIST_FILE = path.join(DATA_DIR, 'assists.json');
let ASSISTS = (() => { try { const a = JSON.parse(fs.readFileSync(ASSIST_FILE, 'utf8')); return Array.isArray(a.list) ? a.list : []; } catch (e) { return []; } })();
function saveAssists(){
  const tmp = ASSIST_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({list: ASSISTS})); fs.renameSync(tmp, ASSIST_FILE);
  try { fs.chmodSync(ASSIST_FILE, 0o600); } catch (e) {}
}
const ST_ZH = {pending: '等待回复', accepted: '已接受', rejected: '已拒绝', done: '已完成', cancelled: '已撤回'};
async function apiAssistCreate(req, u){
  if (!u.realName) throw httpErr(400, '先在「个人信息」里填好姓名，对方才知道是谁请他协助');
  const b = await readBody(req, 256 * 1024);
  const toName = String(b.to || '').trim(), to = findByReal(toName);
  if (!toName) throw httpErr(400, '填一下协助人的姓名');
  if (!to) throw httpErr(404, `没找到「${toName}」：对方要先注册，并在「个人信息」里填好姓名（要一字不差）`);
  if (to.id === u.id) throw httpErr(400, '不能派给自己');
  const steps = (Array.isArray(b.steps) ? b.steps : []).slice(0, 40).map(s => ({t: String(s.t || '').slice(0, 200), due: +s.due || Date.now() + 864e5, done: false}));
  if (!steps.length) throw httpErr(400, '没有要协助的步骤');
  const taskId = String(b.taskId || '').slice(0, 64), sub = String(b.sub || '').slice(0, 200), key = String(b.key || sub).slice(0, 300);
  const dup = ASSISTS.find(a => a.from === u.id && a.taskId === taskId && a.key === key && (a.status === 'pending' || a.status === 'accepted'));
  if (dup) throw httpErr(409, `这一项已经派给 ${dup.toName} 了（${ST_ZH[dup.status]}）`);
  const now = Date.now();
  const a = {id: 'as' + crypto.randomBytes(6).toString('hex'), from: u.id, fromName: displayName(u), to: to.id, toName: displayName(to),
    taskId, key, taskTitle: String(b.taskTitle || '').slice(0, 200), sub, domain: String(b.domain || 'MISC').slice(0, 16),
    note: String(b.note || '').slice(0, 500), steps, status: 'pending', reason: '', created: now, updated: now};
  ASSISTS.push(a); saveAssists();
  console.log(`[assist] ${a.fromName} → ${a.toName} · ${a.sub || a.taskTitle}`);
  return {assist: a};
}
async function apiAssistAct(req, u){
  const b = await readBody(req);
  const a = ASSISTS.find(x => x.id === String(b.id || ''));
  if (!a || (a.to !== u.id && a.from !== u.id)) throw httpErr(404, '这条协助已经不存在了');
  const act = String(b.action || '');
  if (act === 'accept' || act === 'reject') {
    if (a.to !== u.id) throw httpErr(403, '只有被请求的人能回复');
    if (a.status !== 'pending') throw httpErr(409, `这条协助${ST_ZH[a.status]}，不能再回复`);
    a.status = act === 'accept' ? 'accepted' : 'rejected'; a.reason = String(b.reason || '').slice(0, 200);
  } else if (act === 'cancel') {
    if (a.from !== u.id) throw httpErr(403, '只有发起人能撤回');
    if (a.status === 'done') throw httpErr(409, '对方已经做完了，不用撤回');
    a.status = 'cancelled';
  } else throw httpErr(400, '不认识的操作');
  a.updated = Date.now(); saveAssists();
  console.log(`[assist] ${a.id} ${act} by ${displayName(u)}`);
  return {assist: a};
}
function apiAssistList(u){
  const old = Date.now() - 30 * 864e5, keep = a => a.status === 'pending' || a.status === 'accepted' || a.updated > old;
  return {in: ASSISTS.filter(a => a.to === u.id && keep(a)), out: ASSISTS.filter(a => a.from === u.id && keep(a))};
}
/* 协助人上传任务时：他那条协助任务的勾选情况回写到协助记录（全部勾完 = 已完成） */
function syncAssistProgress(u, tasks){
  let dirty = false;
  for (const t of tasks) {
    if (!t || !t.assistOf) continue;
    const a = ASSISTS.find(x => x.id === t.assistOf && x.to === u.id && (x.status === 'accepted' || x.status === 'done'));
    if (!a) continue;
    const st = Array.isArray(t.steps) ? t.steps : [];
    a.steps.forEach((s, k) => { const d = !!(st[k] && st[k].done); if (s.done !== d) { s.done = d; dirty = true; a.updated = Date.now(); } });
    const all = a.steps.every(s => s.done), want = all ? 'done' : 'accepted';
    if (a.status !== want) { a.status = want; a.updated = Date.now(); dirty = true; }
  }
  if (dirty) saveAssists();
}
/* 下发任务时叠上协助状态：发起人那边的步骤显示「谁在协助、进度」；被撤回的协助任务从协助人那边删掉 */
function overlayAssists(u, d){
  const mine = new Map(ASSISTS.filter(a => a.from === u.id).map(a => [a.id, a]));
  for (const t of d.tasks) {
    if (!t || !Array.isArray(t.steps)) continue;
    const seen = {}; let touched = false;
    for (const s of t.steps) {
      const a = s && s.assistId && mine.get(s.assistId); if (!a) continue;
      if (a.status === 'cancelled') { delete s.assistId; delete s.assist; continue; }
      const k = seen[a.id] = (seen[a.id] || 0) + 1;
      s.assist = {id: a.id, toName: a.toName, status: a.status, reason: a.reason || ''};
      if (a.steps[k - 1] && a.steps[k - 1].done) s.done = true;
      touched = true;
    }
    if (touched && t.steps.every(s => s.done) && !t.doneAt) t.doneAt = Date.now();
  }
  for (const t of d.tasks) {
    if (!t || !t.assistOf) continue;
    const a = ASSISTS.find(x => x.id === t.assistOf);
    if (!a || a.status === 'cancelled') d.deleted.push(t.id);
  }
  return d;
}

async function apiRegister(req){
  const b = await readBody(req);
  const name = String(b.name || b.username || '').trim();
  const ip = clientIp(req);
  if (!rateCheck(ip, name)) throw Object.assign(new Error('失败次数过多，请 10 分钟后再试'), {status: 429});
  /* 需要邀请口令才能注册：把 APP_TOKEN 当邀请码用（设了 REG_OPEN=0 就完全开放注册） */
  if (env.REG_OPEN === '0'){
    const invite = String(b.invite || '').trim();
    if (!APP_TOKEN || invite !== APP_TOKEN) throw Object.assign(new Error('注册需要邀请码（问管理员要）'), {status: 403});
  }
  const pw = String(b.password || '');
  if (!NAME_RE.test(name)) throw Object.assign(new Error('用户名要 3~20 位，中英文、数字或 . _ -'), {status: 400});
  if (pw.length < 6) throw Object.assign(new Error('密码至少 6 位'), {status: 400});
  if (pw.length > 128) throw Object.assign(new Error('密码太长了'), {status: 400});
  if (findUser(name)) throw Object.assign(new Error('这个用户名已经被注册了'), {status: 409});
  const salt = crypto.randomBytes(16).toString('hex');
  const u = {id: crypto.randomBytes(8).toString('hex'), username: name, salt, passHash: hashPass(pw, salt),
             created: Date.now(), usage: {day: '', n: 0}};
  USERS.users.push(u); USERS_DIRTY = true; saveUsers();
  console.log(`[auth] 注册 ${u.username} (${u.id})，共 ${USERS.users.length} 人`);
  return {token: issueToken(u), user: publicUser(u)};
}
async function apiLogin(req){
  const b = await readBody(req);
  const name = String(b.name || b.username || '').trim();
  const ip = clientIp(req);
  if (!rateCheck(ip, name)) throw Object.assign(new Error('密码错误次数过多，请 10 分钟后再试'), {status: 429});
  const pw = String(b.password || '');
  const u = findUser(name);
  if (!u || !validPass(pw, u.salt, u.passHash)) {
    rateFail(ip, name);
    throw Object.assign(new Error('用户名或密码不对'), {status: 401});
  }
  console.log(`[auth] 登录 ${u.username}`);
  return {token: issueToken(u), user: publicUser(u)};
}
/* 当天解析次数：按用户独立计数，防止一个人把额度耗光 */
function useQuota(u){
  if (!USER_DAILY_LIMIT || !u) return;                  // 只带 APP_TOKEN 的请求没有用户，不计数
  const day = new Date().toISOString().slice(0, 10);
  if (!u.usage || u.usage.day !== day){ u.usage = {day, n: 0}; USERS_DIRTY = true; }
  if (u.usage.n >= USER_DAILY_LIMIT) throw Object.assign(new Error(`今天的解析次数用完了（每天 ${USER_DAILY_LIMIT} 次），明天再来`), {status: 429});
  u.usage.n++; USERS_DIRTY = true;
}

/* ---------- 语音转文字：App 自己录音（16k 单声道 WAV，每段 ≤25 秒）→ 智谱 GLM-ASR ----------
   很多国产手机没有可用的系统语音识别，所以不依赖手机，统一走云端 */
const ASR_URL = 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions';
const ASR_MODEL = env.ASR_MODEL || 'glm-asr-2512';
async function asr(wav){
  if (wav.length < 1000 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw Object.assign(new Error('不是 WAV 音频'), {status: 400});
  const errors = [];
  for (const core of CORES) {
    try {
      const fd = new FormData();
      fd.append('model', ASR_MODEL); fd.append('stream', 'false');
      fd.append('file', new Blob([wav], {type: 'audio/wav'}), 'speech.wav');
      const r = await fetch(ASR_URL, {method: 'POST', body: fd, signal: AbortSignal.timeout(30000), headers: {'Authorization': 'Bearer ' + core.key}});
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(`HTTP ${r.status} ${j.error ? j.error.code + ' ' + j.error.message : ''}`);
      return {text: String(j.text || '').trim(), core: core.name};
    } catch (e) { errors.push(`${core.name}: ${e.message}`); console.warn('[asr] core ' + core.name + ' failed: ' + e.message); }
  }
  throw Object.assign(new Error('语音识别失败：' + errors.join(' | ')), {status: 502});
}

/* ---------- 下载页更新：电脑端 PUT 白名单里的页面文件 → 写进网站的 nexus 目录（不用登录服务器） ---------- */
const SITE_FILES = ['index.html', 'nexus.css', 'nexus.js'];
async function siteRelease(req, q){
  if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) throw Object.assign(new Error('发布口令不对'), {status: 401});
  if (!SITE_DIR || !fs.existsSync(SITE_DIR)) throw Object.assign(new Error('服务器没配置 NEXUS_SITE_DIR'), {status: 500});
  const name = String(q.get('file') || '');
  if (!SITE_FILES.includes(name)) throw Object.assign(new Error('只能更新 ' + SITE_FILES.join(' / ')), {status: 400});
  const body = await readRaw(req, 512 * 1024);
  if (!body.length) throw Object.assign(new Error('内容为空'), {status: 400});
  const dst = path.join(SITE_DIR, name);
  if (fs.existsSync(dst)) fs.copyFileSync(dst, dst + '.bak');
  fs.writeFileSync(dst + '.tmp', body); fs.renameSync(dst + '.tmp', dst);
  console.log(`[site-release] ${name} ${body.length}B`);
  return {ok: true, file: name, size: body.length};
}

/* ---------- 苹果版网关：作为子进程托管在 IOS_DIR（独立进程，崩了只重启它自己，不影响安卓用的这个主服务） ----------
   代码和网页由电脑端 PUT /api/ios-release 上传（发布口令鉴权）；HTTPS 复用 Apache 已有的 IP 证书 */
const IOS_DIR = env.IOS_DIR || path.join(__dirname, 'ios');
const IOS_PORT = +env.IOS_PORT || 8443;
let iosChild = null, iosBackoff = 1000, iosTimer = null;
function apacheCert(){
  const dirs = ['/etc/apache2/sites-enabled', '/etc/apache2/conf-enabled', '/etc/httpd/conf.d'];
  for (const d of dirs) {
    let files = []; try { files = fs.readdirSync(d).map(f => path.join(d, f)); } catch (e) { continue; }
    for (const f of files) {
      let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
      const c = (t.match(/^\s*SSLCertificateFile\s+(\S+)/mi) || [])[1], k = (t.match(/^\s*SSLCertificateKeyFile\s+(\S+)/mi) || [])[1];
      if (c && k && fs.existsSync(c) && fs.existsSync(k)) return {cert: c, key: k};
    }
  }
  return {cert: '', key: ''};
}
function startIos(){
  iosTimer = null;
  const main = path.join(IOS_DIR, 'gateway.js');
  if (iosChild || env.IOS_GATEWAY === 'off' || !fs.existsSync(main)) return;
  const {cert, key} = apacheCert(), t0 = Date.now();
  iosChild = require('child_process').spawn(process.execPath, [main], {cwd: IOS_DIR, stdio: ['ignore', 'inherit', 'inherit'], env: {...process.env,
    GW_PORT: String(IOS_PORT), GW_UPSTREAM: 'http://127.0.0.1:' + PORT, GW_WEB: path.join(IOS_DIR, 'web'), GW_DATA: path.join(IOS_DIR, 'data'),
    GW_CERT: cert, GW_KEY: key, GW_CONTACT: env.IOS_CONTACT || 'https://8.134.60.49:' + IOS_PORT, RELEASE_TOKEN}});
  iosChild.on('error', e => console.warn('[ios] 启动失败：' + e.message));
  iosChild.on('exit', code => {
    iosChild = null;
    if (Date.now() - t0 > 60000) iosBackoff = 1000;       // 稳定跑过一分钟：退避清零
    console.log(`[ios] 网关退出（${code}），${iosBackoff / 1000} 秒后重启`);
    iosTimer = setTimeout(startIos, iosBackoff); iosBackoff = Math.min(iosBackoff * 2, 60000);
  });
}
function restartIos(){ iosBackoff = 1000; if (iosChild) iosChild.kill(); else if (!iosTimer) startIos(); }
async function iosRelease(req, q){
  if (!RELEASE_TOKEN || req.headers['x-release-token'] !== RELEASE_TOKEN) throw Object.assign(new Error('发布口令不对'), {status: 401});
  const file = String(q.get('file') || '').replace(/\\/g, '/');
  if (file !== 'gateway.js' && !/^web\/[\w.-]+(\/[\w.-]+)*$/.test(file)) throw Object.assign(new Error('只能上传 gateway.js 或 web/ 下的文件'), {status: 400});
  if (file.split('/').some(p => p === '..' || p.startsWith('.'))) throw Object.assign(new Error('文件名不合法'), {status: 400});
  const body = await readRaw(req, 8 * 1024 * 1024), dst = path.join(IOS_DIR, file);
  fs.mkdirSync(path.dirname(dst), {recursive: true});
  if (file === 'gateway.js') {
    const next = path.join(IOS_DIR, 'gateway.next.js');
    fs.writeFileSync(next, body);
    try { require('child_process').execFileSync(process.execPath, ['--check', next], {stdio: 'pipe'}); }
    catch (e) { fs.unlinkSync(next); throw Object.assign(new Error('语法检查没通过：' + String(e.stderr || e.message).slice(0, 300)), {status: 400}); }
    fs.renameSync(next, dst); restartIos();
  } else { fs.writeFileSync(dst + '.tmp', body); fs.renameSync(dst + '.tmp', dst); }
  return {ok: true, file, size: body.length};
}
setTimeout(startIos, 1500);

http.createServer(async (req, res) => {
  const [url, qs] = req.url.split('?');
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (url === '/api/version') return send(res, 200, readVersion() || {});
  if (url === '/api/release' && req.method === 'PUT') {
    try { return send(res, 200, await release(req, new URLSearchParams(qs || ''))); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/site-release' && req.method === 'PUT') {
    try { return send(res, 200, await siteRelease(req, new URLSearchParams(qs || ''))); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/ios-release' && req.method === 'PUT') {
    try { return send(res, 200, await iosRelease(req, new URLSearchParams(qs || ''))); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/server-release' && req.method === 'PUT') {
    try { return send(res, 200, await serverRelease(req)); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/env-release' && req.method === 'PUT') {
    try { return send(res, 200, await envRelease(req)); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  /* ---- 账号 ---- */
  if (url === '/api/auth/register' && req.method === 'POST') {
    try { return send(res, 200, await apiRegister(req)); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/auth/login' && req.method === 'POST') {
    try { return send(res, 200, await apiLogin(req)); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/auth/me' && req.method === 'GET') {
    const u = authOf(req);
    if (!u) return send(res, 401, {error: '没登录或登录已过期'});
    return send(res, 200, {user: publicUser(u), used: u.usage ? u.usage.n : 0});
  }
  /* ---- 各用户自己的数据 ---- */
  if (url === '/api/data' && req.method === 'GET') {
    const u = authOf(req);
    if (!u) return send(res, 401, {error: '没登录或登录已过期'});
    const d = overlayAssists(u, readUserData(u));
    return send(res, 200, {tasks: d.tasks, deleted: d.deleted, updated: d.updated});
  }
  if (url === '/api/data' && req.method === 'PUT') {
    const u = authOf(req);
    if (!u) return send(res, 401, {error: '没登录或登录已过期'});
    try {
      const b = await readBody(req, 8 * 1024 * 1024);      // 任务列表可能比较大，放宽到 8MB
      const tasks = Array.isArray(b.tasks) ? b.tasks : [];
      const deleted = Array.isArray(b.deleted) ? b.deleted.slice(0, 5000) : [];
      if (tasks.length > MAX_TASKS) throw Object.assign(new Error(`任务太多（上限 ${MAX_TASKS} 条）`), {status: 400});
      const d = writeUserData(u, tasks, deleted);
      try { syncAssistProgress(u, tasks); } catch (e) { console.warn('[assist] 同步进度失败：' + e.message); }
      return send(res, 200, {ok: true, count: d.tasks.length, updated: d.updated});
    } catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  /* ---- 个人信息 / 协助任务 ---- */
  if (url === '/api/profile' || url.startsWith('/api/assist')) {
    const u = authOf(req);
    if (!u) return send(res, 401, {error: '没登录或登录已过期'});
    try {
      if (url === '/api/profile' && req.method === 'GET') return send(res, 200, {user: publicUser(u)});
      if (url === '/api/profile' && req.method === 'PUT') return send(res, 200, await apiProfile(req, u));
      if (url === '/api/assist' && req.method === 'GET') return send(res, 200, apiAssistList(u));
      if (url === '/api/assist' && req.method === 'POST') return send(res, 200, await apiAssistCreate(req, u));
      if (url === '/api/assist/act' && req.method === 'POST') return send(res, 200, await apiAssistAct(req, u));
      return send(res, 404, {error: 'not found'});
    } catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/health') {
    const u = authOf(req);
    return send(res, 200, {ok: true, rev: REV, auth: !APP_TOKEN || req.headers['x-app-token'] === APP_TOKEN || !!u,
      users: USERS.users.length, cores: CORES.map(c => ({name: c.name, model: c.model}))});
  }
  /* 地名 → 经纬度（高德 Web 服务 API，可选：.env 里配了 AMAP_KEY 才启用；没配就明确告诉客户端）
     给 App 的「到这附近提醒我」用：AI 拆出的地名可以直接设地理围栏，不用人到现场。
     配了 AMAP_SECRET（私钥）就按高德官方算法自动加数字签名：参数按 key 升序拼成 k1=v1&k2=v2 再接私钥取 md5。
     高德返回异常时把 infocode 透传出去，客户端/运维能看到真实原因（10009=Key 绑定的平台不是「Web服务」） */
  if (url === '/api/geo' && req.method === 'GET') {
    const u = authOf(req);
    if (APP_TOKEN && req.headers['x-app-token'] !== APP_TOKEN && !u) return send(res, 401, {error: '口令不对'});
    const place = String(new URLSearchParams(qs || '').get('place') || '').trim().slice(0, 60);
    if (!place) return send(res, 400, {error: 'place 为空'});
    if (!AMAP_KEY) return send(res, 503, {error: '没有配置高德Key', configured: false});
    try {
      const params = {key: AMAP_KEY, address: place};    // 签名要用未编码的原值
      if (AMAP_SECRET) params.sig = crypto.createHash('md5')
        .update(Object.keys(params).sort().map(k => k + '=' + params[k]).join('&') + AMAP_SECRET)
        .digest('hex');
      const qsAmap = Object.entries(params).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
      const r = await fetch('https://restapi.amap.com/v3/geocode/geo?' + qsAmap, {signal: AbortSignal.timeout(8000)});
      const j = await r.json();
      const amapErr = (j && j.status !== '1') ? {info: j.info || '', infocode: j.infocode || ''} : null;
      if (amapErr) return send(res, 200, {found: false, configured: true, amap: amapErr,
        hint: amapErr.infocode === '10009' ? '这个高德Key绑定的不是「Web服务」平台，去高德控制台建一个 Web服务 类型的Key' : ''});
      if (!j.geocodes || !j.geocodes.length) return send(res, 200, {found: false, configured: true});
      const [lng, lat] = String(j.geocodes[0].location || '').split(',');
      if (!Number(lat) || !Number(lng)) return send(res, 200, {found: false, configured: true});
      return send(res, 200, {found: true, configured: true, lat: +lat, lng: +lng, level: j.geocodes[0].level || ''});
    } catch (e) { return send(res, 502, {error: '高德查询失败：' + e.message, configured: true}); }
  }
  /* 前端「点地图选地点」用的 JS API 配置（Web端 Key + 安全密钥，网页端公开属正常设计；没配就纯搜索+定位） */
  if (url === '/api/geo/config' && req.method === 'GET') {
    return send(res, 200, {jsKey: AMAP_JS_KEY, jsCode: AMAP_JS_CODE});
  }
  /* 地点联想搜索：输入「东门」「星巴克」→ 候选列表（给地点选择器的搜索框用）；带 lat/lng 时优先当前位置附近 */
  if (url === '/api/geo/search' && req.method === 'GET') {
    const u = authOf(req);
    if (APP_TOKEN && req.headers['x-app-token'] !== APP_TOKEN && !u) return send(res, 401, {error: '口令不对'});
    const q = new URLSearchParams(qs || '');
    const kw = String(q.get('kw') || '').trim().slice(0, 60);
    if (!kw) return send(res, 200, {tips: []});
    if (!AMAP_KEY) return send(res, 200, {tips: [], configured: false});
    try {
      const params = {key: AMAP_KEY, keywords: kw};
      const lat = +q.get('lat'), lng = +q.get('lng');
      if (Number.isFinite(lat) && Number.isFinite(lng)) params.location = `${lng.toFixed(6)},${lat.toFixed(6)}`;
      if (AMAP_SECRET) params.sig = crypto.createHash('md5')
        .update(Object.keys(params).sort().map(k => k + '=' + params[k]).join('&') + AMAP_SECRET).digest('hex');
      const r = await fetch('https://restapi.amap.com/v3/assistant/inputtips?' +
        Object.entries(params).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&'), {signal: AbortSignal.timeout(8000)});
      const j = await r.json();
      const flat = v => Array.isArray(v) ? v.filter(Boolean).join('') : String(v || '');
      const tips = (j.tips || []).map(tp => {
        const [lng, lat] = String(tp.location || '').split(',');
        if (!Number(lat) || !Number(lng)) return null;
        return {name: flat(tp.name), ad: (flat(tp.district) + ' ' + flat(tp.address)).trim(), lat: +lat, lng: +lng};
      }).filter(Boolean).slice(0, 12);
      return send(res, 200, {tips, configured: true});
    } catch (e) { return send(res, 200, {tips: [], error: e.message}); }
  }
  /* 逆地理：地图上点了一个点 → 这地方叫什么（设围栏时显示人话） */
  if (url === '/api/geo/regeo' && req.method === 'GET') {
    const u = authOf(req);
    if (APP_TOKEN && req.headers['x-app-token'] !== APP_TOKEN && !u) return send(res, 401, {error: '口令不对'});
    const q = new URLSearchParams(qs || '');
    const lat = +q.get('lat'), lng = +q.get('lng');
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return send(res, 400, {error: '坐标不对'});
    if (!AMAP_KEY) return send(res, 200, {name: `地图选点 ${lng.toFixed(5)},${lat.toFixed(5)}`, configured: false});
    try {
      const params = {key: AMAP_KEY, location: `${lng.toFixed(6)},${lat.toFixed(6)}`, extensions: 'base'};
      if (AMAP_SECRET) params.sig = crypto.createHash('md5')
        .update(Object.keys(params).sort().map(k => k + '=' + params[k]).join('&') + AMAP_SECRET).digest('hex');
      const r = await fetch('https://restapi.amap.com/v3/geocode/regeo?' +
        Object.entries(params).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&'), {signal: AbortSignal.timeout(8000)});
      const j = await r.json();
      const rd = j.regeocode || {};
      const pois = rd.pois || [];
      const name = pois.length ? pois[0].name : (rd.formatted_address || '').replace(/^(.*?省)?(.*?市)?/, m => '') || '地图选点';
      return send(res, 200, {name: String(name).slice(0, 40), ad: String(rd.formatted_address || '').slice(0, 80), configured: true});
    } catch (e) { return send(res, 200, {name: `地图选点 ${lng.toFixed(5)},${lat.toFixed(5)}`, error: e.message}); }
  }
  if (url === '/api/asr' && req.method === 'POST') {
    const u = authOf(req);
    if (APP_TOKEN && req.headers['x-app-token'] !== APP_TOKEN && !u) return send(res, 401, {error: '口令不对'});
    try { return send(res, 200, await asr(await readRaw(req, 4 * 1024 * 1024))); }
    catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/parse' && req.method === 'POST') {
    const u = authOf(req);
    if (APP_TOKEN && req.headers['x-app-token'] !== APP_TOKEN && !u) return send(res, 401, {error: '口令不对'});
    try {
      const b = await readBody(req), text = String(b.text || '').trim();
      if (!text) return send(res, 400, {error: 'text 为空'});
      useQuota(u);
      const r = await parse(text.slice(0, 2000), String(b.now || new Date().toISOString()), !!b.adjust);
      if (u) r.user = u.username;
      return send(res, 200, r);
    } catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  /* ---- 指挥台：判断意图；plan 先返回预览，确认后才执行 ---- */
  if (url === '/api/command' && req.method === 'POST') {
    const u = authOf(req);
    if (!u) return send(res, 401, {error: '指挥台需要登录账号（本地模式会自动按普通登记处理）'});
    try {
      const b = await readBody(req), text = String(b.text || '').trim().slice(0, 500);
      if (!text) return send(res, 400, {error: 'text 为空'});
      useQuota(u);
      const d = readUserData(u);
      const c = await classify(text, String(b.now || new Date().toISOString()), d.tasks);
      const kind = ['new', 'plan', 'reply'].includes(c.kind) ? c.kind : 'new';
      if (kind === 'plan') {
        const actions = sanitizePlan(c, d.tasks);
        if (!actions.length) return send(res, 200, {kind: 'reply', answer: c.answer || '当前任务列表里没有对得上的任务，要不要直接记下来？'});
        const planId = crypto.randomBytes(9).toString('hex');
        PLANS.set(planId, {uid: u.id, actions, exp: Date.now() + 10 * 6e4});
        if (PLANS.size > 500) { const cut = Date.now() - 6e5; for (const [k, v] of PLANS) if (v.exp < cut) PLANS.delete(k); }
        return send(res, 200, {kind, planId, summary: String(c.summary || '').slice(0, 100),
          preview: applyPreview(d.tasks, actions)});
      }
      if (kind === 'reply') return send(res, 200, {kind, answer: String(c.answer || '').slice(0, 600)});
      console.log(`[command] ${u.username}: new`);
      return send(res, 200, {kind});
    } catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  if (url === '/api/command' && req.method === 'PUT') {
    const u = authOf(req);
    if (!u) return send(res, 401, {error: '没登录或登录已过期'});
    try {
      const b = await readBody(req), p = PLANS.get(String(b.planId || ''));
      if (!p || p.uid !== u.id) return send(res, 404, {error: '计划不存在'});
      if (Date.now() > p.exp) { PLANS.delete(String(b.planId)); return send(res, 410, {error: '计划已过期（10 分钟内有效），请再说一次'}); }
      PLANS.delete(String(b.planId));
      const d = readUserData(u);
      const results = applyPlan(d, p.actions);
      writeUserData(u, d.tasks, d.deleted);
      console.log(`[command] ${u.username}: 执行 ${p.actions.length} 项`);
      return send(res, 200, {ok: true, results});
    } catch (e) { return send(res, e.status || 500, {error: e.message}); }
  }
  send(res, 404, {error: 'not found'});
}).listen(PORT, '0.0.0.0', () => console.log(`星环解析服务已启动 :${PORT} · 核心 ${CORES.map(c => c.name + '=' + c.model).join(' / ') || '无'} · 已注册 ${USERS.users.length} 人`));
