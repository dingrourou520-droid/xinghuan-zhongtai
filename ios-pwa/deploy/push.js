// 发布苹果版：重新生成前端（从安卓版前端同步）→ 上传网页文件 → 如网关代码有改动则一并上传（网关自动重启）
// 用法：node ios-pwa/deploy/push.js            （网页 + 网关）
//       node ios-pwa/deploy/push.js --web      （只传网页）
//       node ios-pwa/deploy/push.js --bootstrap（首次：网关还没起来，经主服务上传，主服务托管网关进程）
//       node ios-pwa/deploy/push.js --install  （备用：独立 systemd 安装的一行命令，复制到剪贴板）
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..', '..'), WEB = path.join(__dirname, '..', 'web'), GW = path.join(__dirname, '..', 'gateway', 'gateway.js');
const API = process.env.GW_API || 'https://8.134.60.49:8443';
const args = process.argv.slice(2);

if (args.includes('--install')) {
  // 首次安装：网关代码 gzip+base64 塞进命令里，服务器上粘贴一次即可
  const b64 = zlib.gzipSync(fs.readFileSync(GW), {level: 9}).toString('base64');
  const sh = zlib.gzipSync(fs.readFileSync(path.join(__dirname, 'install.sh')), {level: 9}).toString('base64');
  const cmd = `GW_B64='${b64}' bash -c "$(echo '${sh}' | base64 -d | gunzip)"`;
  fs.writeFileSync(path.join(__dirname, 'install-command.txt'), cmd);
  try { require('child_process').execSync('clip', {input: cmd}); console.log('已复制到剪贴板'); } catch (e) {}
  console.log(`首次安装命令（${cmd.length} 字符）已写入 ios-pwa/deploy/install-command.txt`);
  process.exit(0);
}

const token = process.env.RELEASE_TOKEN || ((fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf8').match(/^RELEASE_TOKEN=(.+)$/m) || [])[1] || '').trim();
if (!token) throw new Error('没有 RELEASE_TOKEN（环境变量或 server/.env）');
process.env.NODE_TLS_REJECT_UNAUTHORIZED = API.includes('127.0.0.1') ? '0' : process.env.NODE_TLS_REJECT_UNAUTHORIZED || '';

require('./patch-web.js');                                // 先从安卓版前端重新生成苹果版

// --bootstrap：网关还没跑起来时，走主服务的 /api/ios-release 上传（主服务把网关当子进程托管）
const BOOT = args.includes('--bootstrap'), MAIN = process.env.MAIN_API || 'http://8.134.60.49:8787';
const put = async (file, body) => {
  const url = BOOT ? `${MAIN}/api/ios-release?file=${encodeURIComponent(file === 'gateway.js' ? file : 'web/' + file)}` : `${API}/gw/release?file=${encodeURIComponent(file)}`;
  const r = await fetch(url, {method: 'PUT', headers: {'X-Release-Token': token}, body});
  const j = await r.json().catch(() => ({error: 'HTTP ' + r.status}));
  if (!r.ok) throw new Error(`${file}：${j.error || r.status}`);
  return j;
};
const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

(async () => {
  const files = walk(WEB).map(f => path.relative(WEB, f).replace(/\\/g, '/')).filter(f => !f.startsWith('.'));
  files.sort((a, b) => (a === 'index.html') - (b === 'index.html'));   // 首页最后传：其它文件都到位了再切换
  for (const f of files) { await put(f, fs.readFileSync(path.join(WEB, f))); }
  console.log(`网页已上传 ${files.length} 个文件`);
  if (!args.includes('--web')) {
    const code = fs.readFileSync(GW), want = crypto.createHash('sha256').update(code).digest('hex').slice(0, 12);
    const h = await fetch(API + '/gw/health').then(r => r.json()).catch(() => ({}));   // 网关还没起来时拿不到，照常上传
    if (h.rev === want) { console.log(`网关已是最新（rev ${want}）`); return; }
    await put('gateway.js', code);
    for (let i = 0; i < 20; i++) {
      await new Promise(ok => setTimeout(ok, 1000));
      try { if ((await (await fetch(API + '/gw/health')).json()).rev === want) { console.log(`网关已更新（rev ${want}）`); return; } } catch (e) {}
    }
    throw new Error('20 秒内没看到新网关上线：服务器上看 journalctl -u xinghuan-ios -n 50');
  }
})().catch(e => { console.error('发布失败：' + e.message); process.exit(1); });
