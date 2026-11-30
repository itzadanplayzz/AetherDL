#!/bin/bash
# AetherDL keepalive: restart bot if node Index.js is not running.
# Run every 10 min via Muse cron. Uses flock to avoid overlapping runs.
exec 9>/tmp/aetherdl-keepalive.lock
flock -n 9 || exit 0
cd "$(dirname "$0")"
if pgrep -f "node -r ./proxy-preload.js [I]ndex.js" > /dev/null; then
  exit 0
fi
# Also check for plain node Index.js (fallback)
if pgrep -f "node [I]ndex.js" > /dev/null; then
  exit 0
fi
# Jangan timpa bot.log (dulu: `> bot.log`) — bukti crash ikut hilang tiap
# restart dan penyebab bot mati tiap ~2 jam tidak pernah ketahuan.
# Append saja, dan rotate kalau sudah di atas 5MB.
if [ -f bot.log ] && [ "$(stat -c%s bot.log 2>/dev/null || echo 0)" -gt 5242880 ]; then
  mv -f bot.log bot.log.old
fi
echo "[$(date '+%Y-%m-%d %H:%M:%S')] AetherDL not running, starting..." >> keepalive.log
echo "[$(date '+%Y-%m-%d %H:%M:%S')] --- keepalive restart ---" >> bot.log
setsid nohup bash run.sh >> bot.log 2>&1 < /dev/null &
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Started, pid $!" >> keepalive.log
