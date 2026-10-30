# 星环中台 NEXUS RING

个人任务中台 · 安卓 App。随口说一段话，云端 GLM 双核把它拆成任务、工作流和提醒，在星环上可视化；退到后台变成悬浮球，随时再记。

完整设计见 [docs/方案设计.md](docs/方案设计.md)。

## 目录

```
app/            安卓 App（Capacitor 7）
  www/          界面（星环、录入、解析动画、工作流），打包进 App，离线可用
  android/      原生工程；悬浮球在 app/src/main/java/com/nexus/ring/
server/         云端解析服务（零依赖 Node），Key 只放在 server/.env
.github/        推到 GitHub 后自动打 APK
```

## 本机试跑

```bash
cd server && node server.js
```

电脑浏览器打开 `app/www/index.html`（或用任意静态服务器），可以预览全部界面。悬浮球在浏览器里是模拟的，点「后台」查看。

## 装到手机

1. 打出 APK：Android Studio 打开 `app/android`，或推到 GitHub 由 Actions 打包。
2. 手机和电脑连同一个 Wi-Fi，App 设置里服务地址填 `http://电脑IP:8787`，口令填 `server/.env` 里的 `APP_TOKEN`，点「测试连接」。
3. 按提示打开悬浮窗、通知、电池白名单权限。
4. 后端上云后，把服务地址换成 `https://你的域名`。
