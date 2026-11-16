#!/bin/bash
# 星环 · 苹果版网关 安装脚本（服务器上 root 执行一次）
# 独立安装在 /opt/xinghuan-ios，独立 systemd 服务 xinghuan-ios，端口 8443；不碰安卓版的主服务 nexus-ring，不碰 Apache
# 网关代码由一键命令以 base64 带进来：GW_B64=<gzip+base64> bash install.sh
set -e
APP=/opt/xinghuan-ios
MAIN_ENV=/opt/nexus-ring/.env
echo "== 星环苹果版网关 安装 =="

# 1. node：和主服务用同一个
NODE=$(systemctl show -p ExecStart nexus-ring 2>/dev/null | grep -o 'path=[^ ;]*' | cut -d= -f2)
[ -x "$NODE" ] || NODE=$(command -v node || true)
[ -x "$NODE" ] || { echo "找不到 node"; exit 1; }
echo "node: $NODE ($($NODE -v))"

# 2. HTTPS 证书：复用 Apache 已经在用的 IP 证书（它自己会续签，网关每 6 小时重读）
CERT=""; KEY=""
for f in $(grep -rlis "SSLCertificateFile" /etc/apache2/sites-enabled /etc/apache2/conf-enabled /etc/httpd/conf.d 2>/dev/null); do
  c=$(grep -i "^\s*SSLCertificateFile" "$f" | head -1 | awk '{print $2}')
  k=$(grep -i "^\s*SSLCertificateKeyFile" "$f" | head -1 | awk '{print $2}')
  if [ -f "$c" ] && [ -f "$k" ]; then CERT=$c; KEY=$k; break; fi
done
[ -n "$CERT" ] || { echo "没找到 Apache 的证书路径"; exit 1; }
echo "证书: $CERT"
openssl x509 -in "$CERT" -noout -subject -ext subjectAltName 2>/dev/null | tr '\n' ' '; echo

# 3. 代码与配置
mkdir -p $APP/web $APP/data
echo "$GW_B64" | base64 -d | gunzip > $APP/gateway.next.js
"$NODE" --check $APP/gateway.next.js
mv $APP/gateway.next.js $APP/gateway.js
RT=$(grep '^RELEASE_TOKEN=' $MAIN_ENV | cut -d= -f2-)
[ -n "$RT" ] || { echo "主服务 .env 里没有 RELEASE_TOKEN"; exit 1; }
cat > $APP/gateway.env <<EOF
GW_PORT=8443
GW_UPSTREAM=http://127.0.0.1:8787
GW_WEB=$APP/web
GW_DATA=$APP/data
GW_CERT=$CERT
GW_KEY=$KEY
GW_CONTACT=https://8.134.60.49:8443
RELEASE_TOKEN=$RT
EOF
chmod 600 $APP/gateway.env
[ -f $APP/web/index.html ] || echo '<!doctype html><meta charset=utf-8><title>星环</title><p>网页文件还没上传</p>' > $APP/web/index.html

# 4. 服务
cat > /etc/systemd/system/xinghuan-ios.service <<EOF
[Unit]
Description=星环 苹果版网关（PWA + 推送提醒）
After=network.target nexus-ring.service
[Service]
WorkingDirectory=$APP
ExecStart=$NODE $APP/gateway.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable xinghuan-ios >/dev/null 2>&1
systemctl restart xinghuan-ios

# 5. 本机防火墙（有就放行 8443；云安全组要在阿里云控制台放行）
if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 8443/tcp >/dev/null; fi
if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --permanent --add-port=8443/tcp >/dev/null && firewall-cmd --reload >/dev/null; fi

sleep 2
echo "健康检查: $(curl -sk https://127.0.0.1:8443/gw/health)"
echo "== 星环苹果版网关 已安装 =="
