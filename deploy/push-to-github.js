// 通过 GitHub Git Data API 完整重建仓库历史并推送（本机代理只放行 api.github.com，git push 通道被 502）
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
  /* 空仓库的 Git Data API 会 409：先用 Contents API 种一个文件让仓库初始化，最后再把 main 强制指到重建的历史上 */
  let seeded = false;
  try {
    await api('PUT', `/repos/${REPO}/contents/.seed`, {message: 'seed: init repo', content: Buffer.from('seed\n').toString('base64')});
    seeded = true; console.log('已用种子文件初始化空仓库');
  } catch (e) { console.log('种子初始化跳过（' + e.message.slice(0, 80) + '），仓库可能非空'); }

  const commits = git(['rev-list', '--reverse', 'HEAD']).trim().split('\n').filter(Boolean);
  console.log('本地提交 ' + commits.length + ' 个，开始重建…');

  const blobDone = new Set();                            // 已在服务端确认存在的 blob
  let parentSha = null, n = 0;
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

  /* 5. main 指向最后一个提交（种子的那个提交变成不可达对象，界面看不到） */
  try { await api('POST', `/repos/${REPO}/git/refs`, {ref: 'refs/heads/main', sha: parentSha}); }
  catch (e) { await api('PATCH', `/repos/${REPO}/git/refs/heads/main`, {sha: parentSha, force: true}); }
  await api('PATCH', `/repos/${REPO}`, {default_branch: 'main'});
  console.log('\n✓ 已重建 ' + commits.length + ' 个提交，main → ' + parentSha.slice(0, 10));
  const info = await api('GET', `/repos/${REPO}`);
  console.log('✓ 仓库地址: ' + info.html_url + '（' + (info.private ? '私有' : '公开') + '）');
})().catch(e => { console.error('失败：' + e.message); process.exit(1); });
