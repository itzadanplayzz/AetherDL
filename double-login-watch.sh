#!/bin/bash
# Watchdog double-login (2026-12-01, aturan user: kalau kejadian lagi,
# langsung fix tanpa tanya). Kalau bot itz jalan padahal holder lain
# (muffu/IRR) aktif & botnya hidup, matikan bot itz (node + run.sh).
# Dijalankan cron tiap 2 menit. Guard di run.sh mencegah respawn.
# Fail-open: bridge mati / tidak bisa verifikasi -> jangan matikan apa-apa.
cd "$(dirname "$0")"
# Bot itz jalan?
pgrep -f "node -r ./proxy-preload.js [I]ndex.js" > /dev/null || exit 0
URL="$(cat "$HOME/workspace/muse-bridge/bridge-url.txt" 2>/dev/null | tr -d ' \n')"
[ -n "$URL" ] || exit 0
M="$(curl -fsS -m 5 "$URL/monitor" 2>/dev/null)" || exit 0
ALIVE="$(echo "$M" | python3 -c "import sys,json; d=json.load(sys.stdin); a=d.get('active') or ''; p=d.get('peers',{}).get(a,{}); alive=p.get('botRunning') is True and (p.get('gatewayAgeSec') if isinstance(p.get('gatewayAgeSec'),(int,float)) else 9999) < 120 and (p.get('pushAgeSec') if isinstance(p.get('pushAgeSec'),(int,float)) else 9999) < 180; print('yes' if (a in ('muffu','IRR') and alive) else 'no')" 2>/dev/null)"
[ "$ALIVE" = "yes" ] || exit 0
# Double-login terkonfirmasi: matikan bot itz (node + run.sh, by PID).
echo "[$(date '+%Y-%m-%d %H:%M:%S')] DOUBLE-LOGIN: holder lain aktif & botnya hidup, matikan bot itz." >> bot.log
NODE_PIDS="$(pgrep -f "node -r ./proxy-preload.js [I]ndex.js" 2>/dev/null)"
RUN_PIDS="$(pgrep -f "bash ./run\.sh" 2>/dev/null)"
[ -n "$NODE_PIDS" ] && kill $NODE_PIDS 2>/dev/null
[ -n "$RUN_PIDS" ] && kill $RUN_PIDS 2>/dev/null
echo "[$(date '+%Y-%m-%d %H:%M:%S')] DOUBLE-LOGIN: bot itz dimatikan (node: $NODE_PIDS, run.sh: $RUN_PIDS)." >> bot.log
