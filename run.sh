#!/bin/bash
cd "$(dirname "$0")"
# Load token from .env (chmod 600, not in repo)
set -a
. ./.env
set +a
# Guard anti double-login (2026-12-01): JANGAN start bot kalau peer lain
# (muffu/IRR) lagi jadi holder DAN botnya hidup. Tanpa guard ini, run.sh
# respawn bot walau itz bukan holder -> 2 bot login token sama -> gateway
# saling tendang (insiden 23:02-23:08 WIB: itz restart manual berkali-kali
# sementara muffu holder). Cek read-only via GET /monitor (tanpa claim,
# tanpa ubah state). Fail-open: bridge mati / URL tidak ada -> boleh start
# (keepalive juga fail-open saat bridge mati).
# Return 0 = holder lain botnya hidup (tahan start), 1 = boleh start.
holder_bot_alive() {
  local url m out active br ga pa
  url="$(cat "$HOME/workspace/muse-bridge/bridge-url.txt" 2>/dev/null | tr -d ' \n')"
  [ -n "$url" ] || return 1
  m="$(curl -fsS -m 5 "$url/monitor" 2>/dev/null)" || return 1
  out="$(echo "$m" | python3 -c "import sys,json; d=json.load(sys.stdin); a=d.get('active') or ''; p=d.get('peers',{}).get(a,{}); print(a, 'true' if p.get('botRunning') is True else 'false', p.get('gatewayAgeSec') if isinstance(p.get('gatewayAgeSec'),(int,float)) else 9999, p.get('pushAgeSec') if isinstance(p.get('pushAgeSec'),(int,float)) else 9999)" 2>/dev/null)" || return 1
  read -r active br ga pa <<<"$out"
  [ "$active" = "muffu" ] || [ "$active" = "IRR" ] || return 1
  [ "$br" = "true" ] && [ "${ga:-9999}" -lt 120 ] && [ "${pa:-9999}" -lt 180 ]
}
# Respawn loop: restart in ~5s on crash, as in previous setup
while true; do
  if holder_bot_alive; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Holder lain aktif & botnya hidup — tahan start, cek lagi 60 dtk." >> bot.log
    sleep 60
    continue
  fi
  node -r ./proxy-preload.js Index.js
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Bot exited with code $?, restarting in 5s..." >> bot.log
  sleep 5
done
