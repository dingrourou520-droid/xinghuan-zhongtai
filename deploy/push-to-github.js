// 通过 GitHub Git Data API 把本地提交推到远端 main（本机代理只放行 api.github.com，git push 通道被 502）
// 远端已有 main 时自动增量：只补本地新提交（沿用原作者/时间/说明）；对不上则全量重建
// 用法：node deploy/push-to-github.js [owner/repo]
// 依赖：Windows 凭据管理器里保存的 GitHub 凭据（git credential fill 取 token）
'use strict';
const fs = require('fs'), path = require('path'), {execFileSync} = require('child_process');
const ROOT = path.join(__dirname, '..');
const REPO = process.argv[2] || 'dingrourou520-droid/xinghuan-zhongtai';
const API = 'https://api.github.com';

const cred = execFileSync('git', ['credential', 'fill'], {input: 'protocol=https\nhost=github.com\n\n', cwd: ROOT}).toString();
const TOKEN = (cred.match(/^password=(.+)$/m) || [])[1].trim();
if (!TOKEN) throw new Error('没有取到 GitHub 凭据');

const H = {Authorization: 'token ' + TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'nexus-push'};
const git = (args, opts) => execFileSync('git', args, {cwd: ROOT, maxBuffer: 64 * 1024 * 1024, ...opts}).toString();
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

async function api(method, url, body, retries){
  for (let i = 0; ; i++) {
    const r = await fetch(API + url, {method, headers: {...H, ...(body ? {'Content-Type': 'application/json'} : {}), ...(body ? {'Content-Length': Buffer.byteLength(JSON.stringify(body))} : {})},
      body: body ? JSON.stringify(body) : undefined});
    if (r.ok) return r.json();
    const t = await r.text();
    // 限流/瞬时错误退避重试
    if (i < 5 && (r.status === 403 && /rate limit/i.test(t) || r.status >= 500 || r.status === 409)) { await sleep(1500 * (i + 1)); continue; }
    throw new Error(method + ' ' + url + ' → HTTP ' + r.status + ' ' + t.slice(0, 300));
  }
}

(async () => {
  /* 先看远端 main 的 HEAD，能对上本地提交就走增量：只补新增的提交 */
  let remoteHead = null, remoteMsg = null, remoteDate = null;
  try {
    const ref = await api('GET', `/repos/${REPO}/git/ref/heads/main`);
    remoteHead = ref.object.sha;
    const rc = await api('GET', `/repos/${REPO}/git/commits/${remoteHead}`);
    remoteMsg = rc.message; remoteDate = rc.author ? rc.author.date : null;
  } catch (e) { console.log('远端还没有 main 分支，走全量重建'); }

  let base = null;                                          // 本地里与远端 HEAD 对应的提交
  if (remoteHead) {
    const list = git(['log', '--format=%H\x1f%aI\x1f%s', '-n', '500']).trim().split('\n');
    const hit = list.find(l => { const [h, d, s] = l.split('\x1f');
      return remoteMsg && remoteMsg.split('\n')[0] === s && remoteDate && new Date(d).getTime() === new Date(remoteDate).getTime(); });
    if (hit) base = hit.split('\x1f')[0];
    if (!base) console.log('远端 HEAD 在本地找不到对应提交，走全量重建');
  }

  const commits = base
    ? git(['rev-list', '--reverse', base + '..HEAD']).trim().split('\n').filter(Boolean)
    : git(['rev-list', '--reverse', 'HEAD']).trim().split('\n').filter(Boolean);
  if (!commits.length) { console.log('✓ 本地没有新提交，远端已是最新'); return; }
  console.log((base ? '增量推送 ' : '全量重建 ') + commits.length + ' 个提交…');

  /* 已在远端存在的 blob：远端 HEAD 的全量树 + 本次运行传过的 */
  const blobDone = new Set();
  if (base) {
    try {
      const t = git(['ls-tree', '-r', base]).trim().split('\n').filter(Boolean);
      t.forEach(l => { const m = l.match(/^\d+ blob ([0-9a-f]+)\t/); if (m) blobDone.add(m[1]); });
    } catch (e) {}
  }

  /* 增量时父提交从远端 HEAD 的 SHA 开始（远端重建过的提交 SHA 与本地不同）；全量从零开始 */
  let parentSha = base ? remoteHead : null, n = 0;
  for (const c of commits) {
    n++;
    /* 1. 这个提交的全部文件（全量快照，省去增量/删除的边界处理） */
    const entries = git(['ls-tree', '-r', c]).trim().split('\n').filter(Boolean).map(l => {
      const m = l.match(/^(\d+) (blob|commit) ([0-9a-f]+)\t(.+)$/);
      if (!m) throw new Error('ls-tree 解析失败: ' + l);
      return {mode: m[1], type: m[2], sha: m[3], path: m[4]};
    });
    if (entries.some(e => e.type === 'commit')) throw new Error('有 submodule，不支持');
    /* 2. 缺的 blob 传上去（sha 是内容哈希，服务端算出来的一定一样） */
    let uploaded = 0;
    for (const e of entries) {
      if (e.type !== 'blob' || blobDone.has(e.sha)) continue;
      const buf = execFileSync('git', ['cat-file', 'blob', e.sha], {cwd: ROOT, maxBuffer: 64 * 1024 * 1024});
      const r = await api('POST', `/repos/${REPO}/git/blobs`, {content: buf.toString('base64'), encoding: 'base64'});
      if (r.sha !== e.sha) throw new Error(`blob sha 不一致: ${e.path} 本地 ${e.sha} 远端 ${r.sha}`);
      blobDone.add(e.sha); uploaded++;
    }
    /* 3. 建快照树（路径带斜杠 API 会自动建中间目录树） */
    const tree = await api('POST', `/repos/${REPO}/git/trees`, {tree: entries.map(e => ({path: e.path, mode: e.mode, type: 'blob', sha: e.sha}))});
    /* 4. 建提交：沿用原作者/时间/说明 */
    const raw = git(['cat-file', 'commit', c]);
    const parse = tag => {
      const m = raw.match(new RegExp(`^${tag} (.*) <([^>]+)> (\\d+) ([+-]\\d{4})$`, 'm'));
      if (!m) return null;
      return {name: m[1], email: m[2], date: new Date(+m[3] * 1000).toISOString()};
    };
    const author = parse('author'), committer = parse('committer');
    const message = git(['log', '--format=%B', '-n', '1', c]);
    const commit = await api('POST', `/repos/${REPO}/git/commits`,
      {message, tree: tree.sha, parents: parentSha ? [parentSha] : [], author, committer});
    parentSha = commit.sha;
    const subj = message.split('\n')[0].slice(0, 44);
    console.log(`  [${n}/${commits.length}] ${subj}${uploaded ? ` · 上传 ${uploaded} 个文件` : ''}`);
  }

  /* main 指向最后一个提交 */
  if (parentSha === remoteHead) { console.log('✓ 无需更新'); return; }
  try { await api('POST', `/repos/${REPO}/git/refs`, {ref: 'refs/heads/main', sha: parentSha}); }
  catch (e) { await api('PATCH', `/repos/${REPO}/git/refs/heads/main`, {sha: parentSha, force: true}); }
  console.log('\n✓ 已推送，main → ' + parentSha.slice(0, 10));
  const info = await api('GET', `/repos/${REPO}`);
  console.log('✓ 仓库地址: ' + info.html_url + '（' + (info.private ? '私有' : '公开') + '）');
})().catch(e => { console.error('失败：' + e.message); process.exit(1); });
