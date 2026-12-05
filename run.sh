#!/bin/bash
cd "$(dirname "$0")"
# Load token from .env (chmod 600, not in repo)
set -a
. ./.env
set +a
# Guard anti double-login (2026-12-01, peer-aware 2026-12-06): JANGAN start
# bot kalau peer LAIN (bukan diri sendiri) lagi jadi holder DAN botnya
# hidup. Tanpa guard ini, run.sh respawn bot walau itz bukan holder -> 2
# bot login token sama -> gateway saling tendang (insiden 23:02-23:08 WIB:
# itz restart manual berkali-kali sementara muffu holder). Peer lokal
# dibaca dari peer.txt (isi: itz / muffu / IRR, satu baris) — kalau file
# tidak ada, anggap peer lokal = itz (kompatibel lama). Perbaikan
# peer-aware: guard lama menahan start walau holder-nya diri sendiri
# (active=muffu di VM muffu dianggap holder lain) -> monitor start run.sh
# kedua sementara guard menahan yang pertama -> double-bot (insiden muffu
# 01:15 WIB 2026-12-06). Cek read-only via GET /monitor (tanpa claim,
# tanpa ubah state). Fail-open: bridge mati / URL tidak ada -> boleh start
# (keepalive juga fail-open saat bridge mati).
# Sinyal hidup = gateway peer SEGAR (status 0 = READY, ageSec < 120) +
# push segar (< 180 dtk). Bot menulis gateway-alive.json tiap 10 dtk saat
# READY, jadi gateway adalah ground truth — JANGAN pakai botRunning sebagai
# syarat wajib. Insiden 2026-12-04 14:23 WIB: muffu lapor botRunning:false
# padahal gateway-nya segar (status 0), guard lama buta -> bot itz start
# ganda dengan bot muffu (double-login). Perbaikan yang sama di
# failover-claim-itz.sh (peer_bot_alive/peer_bot_down) dan
# double-login-watch.sh.
# Return 0 = holder lain botnya hidup (tahan start), 1 = boleh start.
holder_bot_alive() {
  local url m out active gs ga pa peer
  peer="$(tr -d ' \n' < peer.txt 2>/dev/null)"
  [ -n "$peer" ] || peer="itz"
  url="$(cat "$HOME/workspace/muse-bridge/bridge-url.txt" 2>/dev/null | tr -d ' \n')"
  [ -n "$url" ] || return 1
  m="$(curl -fsS -m 5 "$url/monitor" 2>/dev/null)" || return 1
  out="$(echo "$m" | python3 -c "import sys,json; d=json.load(sys.stdin); a=d.get('active') or ''; p=d.get('peers',{}).get(a,{}); g=p.get('gateway') or {}; print(a, g.get('status') if isinstance(g.get('status'),int) else -1, p.get('gatewayAgeSec') if isinstance(p.get('gatewayAgeSec'),(int,float)) else 9999, p.get('pushAgeSec') if isinstance(p.get('pushAgeSec'),(int,float)) else 9999)" 2>/dev/null)" || return 1
  read -r active gs ga pa <<<"$out"
  # Holder-nya diri sendiri -> bukan holder lain, boleh start.
  [ -n "$active" ] && [ "$active" != "$peer" ] || return 1
  [ "${gs:-(-1)}" = "0" ] && [ "${ga:-9999}" -lt 120 ] && [ "${pa:-9999}" -lt 180 ]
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
