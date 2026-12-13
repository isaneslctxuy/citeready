#!/usr/bin/env bash
# CiteReady 美国轻量 VPS 新手一键部署脚本（支持 Ubuntu / Debian）
# 用法：在解压后的 citeready 目录下运行：
#   sudo bash deploy/vps-install.sh

set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE_NAME="citeready"
PORT="${PORT:-3000}"

echo "=== [1/4] 检查 Node.js 版本（需要 Node 20+）==="
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 20 ]; then
  echo "正在自动安装 Node.js 22 LTS..."
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "当前 Node 版本: $(node -v)"

echo "=== [2/4] 运行自带测试确认程序正常 ==="
cd "$APP_DIR"
node --test tests/*.test.js

echo "=== [3/4] 生成随机安全密钥与环境配置 ==="
ENV_FILE="$APP_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  SECRET=$(openssl rand -hex 24)
  cat > "$ENV_FILE" <<EOF
PORT=$PORT
HOST=0.0.0.0
LICENSE_SECRET=$SECRET
# 新手第1阶段（自己接闲鱼/小红书单用）：设为 true，直接点按钮下载修复包，无需输授权码
# 第2阶段（挂上域名对外公开收美元时）：改成 false
LOCAL_OPERATOR_MODE=true
SUPPORT_EMAIL=support@yourdomain.com
PRO_CHECKOUT_URL=#pricing
AGENCY_CHECKOUT_URL=#pricing
EOF
  echo "已创建配置文件: $ENV_FILE"
else
  echo "检测到已有配置文件 $ENV_FILE，保留原配置。"
fi

echo "=== [4/4] 配置 systemd 后台常驻（关闭 SSH 窗口也不会停）==="
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=CiteReady GEO Auditor Service
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) $APP_DIR/src/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
systemctl restart "$SERVICE_NAME"

PUBLIC_IP=$(curl -s --max-time 4 https://api.ipify.org || echo "你的VPS公网IP")
echo ""
echo "======================================================"
echo "✅ 部署成功！CiteReady 已在后台运行！"
echo "👉 浏览器打开： http://${PUBLIC_IP}:${PORT}"
echo "⚠️ 注意：如果打不开，请去 VPS 控制台防火墙放行 TCP ${PORT} 端口。"
echo "常用命令："
echo "  查看运行状态： sudo systemctl status ${SERVICE_NAME}"
echo "  修改配置重启： sudo systemctl restart ${SERVICE_NAME}"
echo "======================================================"
