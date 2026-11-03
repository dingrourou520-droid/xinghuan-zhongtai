// 打包 APK：同步代码到英文路径 → gradle assembleDebug → 拷回项目根目录
// 用法：node deploy/build-apk.js
'use strict';
const fs = require('fs'), path = require('path'), {execSync} = require('child_process');
const ROOT = path.join(__dirname, '..'), APP = path.join(ROOT, 'app'), BUILD = 'D:/dev/nexus-build';
const JAVA = 'D:\\dev\\jdk-21', SDK = 'D:\\dev\\android-sdk';
const env = {...process.env, JAVA_HOME: JAVA, ANDROID_HOME: SDK, PATH: JAVA + '\\bin;' + process.env.PATH};

// 1. 同步：先删目标再拷。Windows 上 fs.cpSync 偶尔会对刚建的文件报 ESRCH，改成手工逐个复制
const SKIP = /(^|[\\/])(node_modules|\.gradle)([\\/]|$)|[\\/]android[\\/](app[\\/]build|build)([\\/]|$)/;
function copyTree(src, dst){
  fs.mkdirSync(dst, {recursive: true});
  for (const e of fs.readdirSync(src, {withFileTypes: true})){
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (SKIP.test(path.relative(APP, s))) continue;
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isFile()) { try { fs.copyFileSync(s, d); } catch(err){ console.warn('    跳过', e.name, err.code); } }
  }
}
for (const d of ['www', 'android/app/src', 'android/keystore']) {
  const t = path.join(BUILD, d);
  if (fs.existsSync(t)) fs.rmSync(t, {recursive: true, force: true});
}
fs.mkdirSync(BUILD, {recursive: true});
copyTree(APP, BUILD);
fs.writeFileSync(path.join(BUILD, 'android/local.properties'), 'sdk.dir=D:/dev/android-sdk\n');
console.log('[1/3] 已同步到', BUILD);

execSync('npx cap sync android', {cwd: BUILD, stdio: 'inherit', env});
console.log('[2/3] cap sync 完成');

const AND = BUILD.replace(/\//g, '\\') + '\\android';
execSync(`"${AND}\\gradlew.bat" assembleDebug --no-daemon -q`, {cwd: AND, stdio: 'inherit', env});
const apk = path.join(BUILD, 'android/app/build/outputs/apk/debug/app-debug.apk');
if (!fs.existsSync(apk)) throw new Error('没有生成 APK');

const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
const out = path.join(ROOT, `星环中台-v${pkg.version}.apk`);
fs.copyFileSync(apk, out);
console.log(`[3/3] ${(fs.statSync(apk).size / 1048576).toFixed(1)} MB → ${out}`);

// 部署包里的安装包也换新的
const bundled = path.join(__dirname, 'bundle/site/nexus');
if (fs.existsSync(bundled)) {
  fs.copyFileSync(apk, path.join(bundled, 'nexus-ring.apk'));
  const [a, b, c] = pkg.version.split('.').map(Number);
  const sha256 = require('crypto').createHash('sha256').update(fs.readFileSync(apk)).digest('hex');
  fs.writeFileSync(path.join(bundled, 'version.json'), JSON.stringify({
    version: pkg.version, code: a * 10000 + b * 100 + c, size: fs.statSync(apk).size, sha256,
    date: new Date().toISOString().slice(0, 10), notes: '新增账号注册登录：多人使用数据各自独立，可云端同步', url: 'nexus-ring.apk'}));
  console.log('    部署包里的 APK 也已更新');
}
