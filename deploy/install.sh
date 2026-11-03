#!/usr/bin/env bash
# 星环中台 · 服务器端安装脚本（由「一键部署.bat」上传后自动执行，root 身份）
# 做四件事：起解析服务（systemd 守护）→ 找到网站静态目录 → 放下载页 → 首页加入口（先备份）
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
APP=/opt/nexus-ring
SITE_PORT=18376
STAMP=$(date +%Y%m%d-%H%M%S)
ok(){ printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn(){ printf '  \033[33m!\033[0m %s\n' "$*"; }

echo "== 1/4 解析服务（GLM 双核）"
NODE=$(command -v node || true)
[ -z "$NODE" ] && NODE=$(ls -d /root/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1 || true)
[ -z "$NODE" ] && NODE=$(ps -eo args | awk '$1 ~ /node$/ {print $1; exit}' || true)
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then echo "  ✗ 没找到 node，请先安装 Node 18+ 再重跑"; exit 1; fi
ok "node: $NODE ($("$NODE" -v))"
mkdir -p "$APP"
[ -f "$APP/.env" ] && cp "$APP/.env" "$APP/.env.bak-$STAMP"
cp "$HERE/server/server.js" "$APP/server.js"
# .env：服务器上已有的优先（别覆盖改过的密钥），缺的键从新包里补
if [ ! -f "$APP/.env" ]; then
  cp "$HERE/server/.env" "$APP/.env"
else
  while IFS= read -r line; do
    key=$(printf '%s' "$line" | sed -n 's/^\([A-Z0-9_]*\)=.*/\1/p')
    [ -z "$key" ] && continue
    grep -q "^$key=" "$APP/.env" || printf '%s\n' "$line" >> "$APP/.env"
  done < <(grep -E '^[A-Z0-9_]+=' "$HERE/server/.env")
fi
chmod 600 "$APP/.env"
# 账号数据目录：用户表、每个人的任务。升级时保留，不能被清掉
mkdir -p "$APP/data"
chmod 700 "$APP/data"
cat > /etc/systemd/system/nexus-ring.service <<UNIT
[Unit]
Description=Nexus Ring parse service (GLM dual core)
After=network-online.target

[Service]
WorkingDirectory=$APP
ExecStart=$NODE $APP/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable nexus-ring >/dev/null 2>&1
systemctl restart nexus-ring
sleep 2
if curl -sf http://127.0.0.1:8787/api/health >/dev/null; then ok "解析服务已启动：$(curl -s http://127.0.0.1:8787/api/health)"; else warn "解析服务没响应，查看日志：journalctl -u nexus-ring -n 50"; fi
if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd -q --permanent --add-port=8787/tcp && firewall-cmd -q --reload && ok "firewalld 已放行 8787"; fi
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then ufw allow 8787/tcp >/dev/null && ok "ufw 已放行 8787"; fi

echo "== 2/4 找网站静态目录（与 :$SITE_PORT 首页内容一致的那份）"
LIVE=$(curl -s "http://127.0.0.1:$SITE_PORT/" | md5sum | cut -d' ' -f1)
WEB=""
while IFS= read -r f; do
  d=$(dirname "$f")
  [ -f "$d/index.html" ] || continue
  if [ "$(md5sum < "$d/index.html" | cut -d' ' -f1)" = "$LIVE" ]; then WEB="$d"; break; fi
  [ -z "${FALLBACK:-}" ] && FALLBACK="$d"
done < <(find / -xdev -name kairos.html -not -path '*/node_modules/*' -not -path '/proc/*' 2>/dev/null)
if [ -z "$WEB" ]; then
  if [ -n "${FALLBACK:-}" ]; then WEB="$FALLBACK"; warn "首页内容没对上（可能有缓存或模板），按 $WEB 处理"; else echo "  ✗ 没找到网站目录（找 kairos.html 失败）"; exit 1; fi
fi
ok "网站目录：$WEB"
sed -i '/^NEXUS_SITE_DIR=/d' "$APP/.env" && echo "NEXUS_SITE_DIR=$WEB/nexus" >> "$APP/.env"   # 一键更新：新版 APK 发布到这里

echo "== 3/4 下载页 /nexus/"
rm -rf "$WEB/nexus.new" && cp -r "$HERE/site/nexus" "$WEB/nexus.new"
[ -d "$WEB/nexus" ] && mv "$WEB/nexus" "$WEB/nexus.bak-$STAMP"
mv "$WEB/nexus.new" "$WEB/nexus"
ok "已放置 $(du -sh "$WEB/nexus" | cut -f1)，APK：$(ls -la "$WEB/nexus/nexus-ring.apk" 2>/dev/null | awk '{print $5}') 字节"

echo "== 4/4 首页入口"
if grep -q 'id="nexus-entry"' "$WEB/index.html"; then
  ok "首页已有入口，跳过"
else
  cp "$WEB/index.html" "$WEB/index.html.bak-$STAMP"
  awk -v snipf="$HERE/entry.html" 'BEGIN{ while ((getline l < snipf) > 0) snip = snip l "\n" }
    { i = index($0, "</main>"); if (!done && i) { $0 = substr($0, 1, i - 1) snip substr($0, i); done = 1 } print }' "$WEB/index.html.bak-$STAMP" > "$WEB/index.html"
  if grep -q 'id="nexus-entry"' "$WEB/index.html"; then ok "已插入首页（备份：index.html.bak-$STAMP）"; else cp "$WEB/index.html.bak-$STAMP" "$WEB/index.html"; warn "首页没找到 </main>，已还原，未插入"; fi
fi

systemctl restart nexus-ring && sleep 2
echo "== 验证"
printf '  更新接口     → %s\n' "$(curl -s http://127.0.0.1:8787/api/version)"
printf '  /nexus/      → %s\n' "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$SITE_PORT/nexus/")"
printf '  /nexus/*.apk → %s\n' "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$SITE_PORT/nexus/nexus-ring.apk")"
printf '  首页入口     → %s\n' "$(curl -s "http://127.0.0.1:$SITE_PORT/" | grep -c 'nexus-entry') 处"
echo
echo "完成。还差一步只能在阿里云控制台做：安全组入方向放行 TCP 8787（App 连解析服务用）。"
echo "App 设置里的口令：$(grep '^APP_TOKEN=' "$APP/.env" | cut -d= -f2)"
