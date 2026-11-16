# 星环 · 苹果版（网页 App）

和安卓版完全独立：不改 `app/`（安卓）和 `server/`（主服务）的任何代码，单独部署成服务器上的 `xinghuan-ios` 服务（端口 8443）。

| 部分 | 位置 | 说明 |
|---|---|---|
| 前端 | `web/` | 由 `deploy/patch-web.js` 从安卓版前端自动生成：接口走同源网关、隐藏悬浮球等安卓专属设置、浏览器录音转文字、推送提醒、Siri 快捷指令 |
| 网关 | `gateway/gateway.js` | 零依赖 Node：HTTPS（复用 Apache 的 IP 证书）、`/api/*` 转发主服务、Web Push 到点提醒、`/gw/c/<key>` 快捷指令记任务、`/gw/release` 自更新 |
| 部署 | `deploy/` | `install.sh` 首次安装；`push.js` 以后每次发布 |

## iPhone 上怎么用

1. Safari 打开 `https://8.134.60.49:8443` → 底部「分享」→「添加到主屏幕」
2. 从主屏图标打开 → 登录账号（和安卓同一个账号，任务自动同步）
3. 设置 →「开启提醒」→ 允许通知（iOS 16.4 及以上）
4. 设置 → 复制快捷指令地址，按页面步骤建「记到星环」，可设成「轻点背面两下」或用 Siri 说

## 发布

```bash
node ios-pwa/deploy/push.js          # 从安卓前端重新生成 → 上传网页 → 网关有改动就一并更新
node ios-pwa/deploy/push.js --web    # 只传网页
node ios-pwa/deploy/push.js --install  # 生成首次安装命令（服务器上粘贴一次）
```

部署方式：网关由主服务（nexus-ring）作为独立子进程托管——网关崩了只重启它自己，主服务不受影响；`node ios-pwa/deploy/push.js --bootstrap` 经主服务的 `/api/ios-release` 上传。阿里云安全组需放行 TCP 8443（已放行）。`deploy/install.sh` 是备用的独立 systemd 安装方式。
