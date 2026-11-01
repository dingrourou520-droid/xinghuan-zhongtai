// 发布新版本：升版本号 → 同步到英文路径打包目录 → 打 APK → 上传云端（App 里会收到「发现新版本」）
// 用法：node deploy/release.js "更新说明"            （默认补丁号 +1：0.1.1 → 0.1.2）
//       node deploy/release.js "更新说明" minor      （次版本号 +1：0.1.x → 0.2.0）
//       node deploy/release.js --no-upload           （只打包不上传）
'use strict';
const fs = require('fs'), path = require('path'), {execSync} = require('child_process');
const ROOT = path.join(__dirname, '..'), APP = path.join(ROOT, 'app'), BUILD = 'D:/dev/nexus-build';
const JAVA = 'D:\\dev\\jdk-21', SDK = 'D:\\dev\\android-sdk', API = 'http://8.134.60.49:8787';
const args = process.argv.slice(2), noUpload = args.includes('--no-upload');
const nf = args.indexOf('--notes-file');                 // release.bat 用文件传说明，避开 cmd 的中文乱码
const notesFile = nf >= 0 ? path.resolve(args[nf + 1]) : null;
const notes = (notesFile && fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8') : args.find((a, i) => !a.startsWith('--') && i !== nf + 1 && !['patch', 'minor', 'major'].includes(a)) || '').trim();
const bump = args.find(a => ['patch', 'minor', 'major'].includes(a)) || 'patch';
const step = (n, s) => console.log(`\n[${n}] ${s}`);
const run = (cmd, cwd) => execSync(cmd, {cwd, stdio: 'inherit', env: {...process.env, JAVA_HOME: JAVA, ANDROID_HOME: SDK}});

// 1. 版本号
const pkgFile = path.join(APP, 'package.json'), pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
let [a, b, c] = pkg.version.split('.').map(Number);
if (bump === 'major') { a++; b = 0; c = 0; } else if (bump === 'minor') { b++; c = 0; } else c++;
const version = `${a}.${b}.${c}`, code = a * 10000 + b * 100 + c;
step(1, `版本 ${pkg.version} → ${version}（versionCode ${code}）`);
pkg.version = version; fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');

// 2. 同步到英文路径（Android 构建在中文路径下会失败），保留 Gradle 缓存
step(2, '同步代码到 ' + BUILD);
for (const d of ['www', 'android/app/src', 'android/keystore']) fs.rmSync(path.join(BUILD, d), {recursive: true, force: true});
fs.mkdirSync(BUILD, {recursive: true});
fs.cpSync(APP, BUILD, {recursive: true, filter: s => !/[\\/]android[\\/](app[\\/]build|\.gradle|build)([\\/]|$)/.test(s)});
fs.writeFileSync(path.join(BUILD, 'android/local.properties'), 'sdk.dir=D:/dev/android-sdk\n');
run('npx cap sync android', BUILD);

// 3. 打包
step(3, '打包 APK（约 1~2 分钟）');
const AND = BUILD.replace(/\//g, '\\') + '\\android';
run(`"${AND}\\gradlew.bat" assembleDebug --no-daemon -q`, AND);   // 写完整路径：这台机器的 cmd 不在当前目录里找可执行文件
const apk = path.join(BUILD, 'android/app/build/outputs/apk/debug/app-debug.apk');
if (!fs.existsSync(apk)) throw new Error('没有生成 APK');
const out = path.join(ROOT, `星环中台-v${version}.apk`);
fs.copyFileSync(apk, out);
console.log(`    ${(fs.statSync(apk).size / 1048576).toFixed(1)} MB → ${out}`);
// 部署包里的安装包也换成最新的，以后重装服务器时版本一致
const bundled = path.join(__dirname, 'bundle/site/nexus');
if (fs.existsSync(bundled)) {
  fs.copyFileSync(apk, path.join(bundled, 'nexus-ring.apk'));
  const buf = fs.readFileSync(apk), sha256 = require('crypto').createHash('sha256').update(buf).digest('hex');
  fs.writeFileSync(path.join(bundled, 'version.json'), JSON.stringify({version, code, size: buf.length, sha256, date: new Date().toISOString().slice(0, 10), notes, url: 'nexus-ring.apk'}));
}

// 4. 上传
if (noUpload) { console.log('\n已跳过上传（--no-upload）'); process.exit(0); }
step(4, '上传到云端 ' + API);
const env = fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf8');
const token = (env.match(/^RELEASE_TOKEN=(.+)$/m) || [])[1];
if (!token) throw new Error('server/.env 里没有 RELEASE_TOKEN');
const q = new URLSearchParams({version, code: String(code), notes});
fetch(`${API}/api/release?${q}`, {method: 'PUT', headers: {'X-Release-Token': token.trim(), 'Content-Type': 'application/vnd.android.package-archive'}, body: fs.readFileSync(apk)})
  .then(r => r.json().then(j => ({ok: r.ok, j})))
  .then(({ok, j}) => {
    if (!ok) { console.error('    上传失败：' + (j.error || JSON.stringify(j))); process.exit(1); }
    console.log(`    已上线 v${j.version}（${j.code}）· sha256 ${j.sha256.slice(0, 12)}…`);
    console.log('\n完成。手机打开 App（或从后台切回来）就会提示「发现新版本」。');
  })
  .catch(e => { console.error('    上传失败：' + e.message + '（服务器 8787 端口是否可达？）'); process.exit(1); });
