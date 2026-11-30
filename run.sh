#!/bin/bash
cd "$(dirname "$0")"
# Load token from .env (chmod 600, not in repo)
set -a
. ./.env
set +a
# Respawn loop: restart in ~5s on crash, as in previous setup
while true; do
  node -r ./proxy-preload.js Index.js
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bot exited with code $?, restarting in 5s..." >> bot.log
  sleep 5
done
