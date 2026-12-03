#!/bin/bash
# Jalankan AFK Bot (token di .env, mode 600).
cd "$(dirname "$0")"
export https_proxy="${https_proxy:-http://127.0.0.1:8080}"
export HTTPS_PROXY="$https_proxy"
export http_proxy="$https_proxy"
export HTTP_PROXY="$https_proxy"
exec node -r ./proxy-preload.js index.js >> bot.log 2>&1
