#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "没有找到 Node.js，请先安装：https://nodejs.org/"
  exit 1
fi
echo "正在启动「看得见」… 打开 http://localhost:8787"
node server/server.js
