# 星环中台 NEXUS RING

个人任务中台 · 安卓 App。随口说一段话，云端 GLM 双核把它拆成任务、工作流和提醒，在星环上可视化；退到后台变成悬浮球，随时再记。

完整设计见 [docs/方案设计.md](docs/方案设计.md)。

## 多人使用

App 里可以**注册 / 登录账号**。登录后每个人的任务、步骤、提醒各自独立存云端，互相看不见；换手机登录同一个账号，数据还在。

- 用户名 3~20 位（中英文、数字），密码 6 位以上，服务端只存 scrypt 哈希
- 「设置」页可以切换账号、退出登录；不登录也能用，数据只存本机（跟以前一样）
- 首次用账号功能时，本机原来的任务会自动归到这个账号

服务器端账号数据在 `/opt/nexus-ring/data`，升级时保留。

## 目录

```
app/            安卓 App（Capacitor 7）
  www/          界面（星环、录入、解析动画、工作流、账号），打包进 App，离线可用
  android/      原生工程；悬浮球在 app/src/main/java/com/nexus/ring/
server/         云端解析服务（零依赖 Node），Key 只放在 server/.env
  data/         账号与各用户数据（自动生成，勿删）
deploy/         打包、发布、部署脚本
.github/        推到 GitHub 后自动打 APK
```

## 本机试跑

```bash
cd server && node server.js
```

电脑浏览器打开 `app/www/index.html`（或用任意静态服务器），可以预览全部界面。悬浮球在浏览器里是模拟的，点「后台」查看。

多人隔离的自动化测试（需要服务已启动）：

```bash
node deploy/test-accounts.js http://127.0.0.1:8787
```

## 装到手机

1. 打出 APK：Android Studio 打开 `app/android`，或推到 GitHub 由 Actions 打包。
2. 手机和电脑连同一个 Wi-Fi，App 设置里服务地址填 `http://电脑IP:8787`，口令填 `server/.env` 里的 `APP_TOKEN`，点「测试连接」。
3. 多人一起用：各自在 App 里注册一个账号即可，不再需要共享 `APP_TOKEN`。
4. 按提示打开悬浮窗、通知、电池白名单权限。
5. 后端上云后，把服务地址换成 `https://你的域名`。
