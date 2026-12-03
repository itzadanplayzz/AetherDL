# AFK Bot

Bot Discord sederhana: join VC dan diam (AFK). Cuma 2 slash command.

## Command
- `/join` — Bot join VC tempat kamu berada, lalu diam (AFK). Tidak muter musik.
- `/dc` — Bot disconnect dari VC.

## Setup
1. Isi `.env` (mode 600, jangan di-commit):
   - `BOT_TOKEN` — token bot Discord.
   - `TEST_GUILD_ID` — ID server untuk testing (command didaftarkan per-guild, muncul instan).
2. `npm install`
3. `bash run.sh` (atau `npm start`)

## Catatan
- Bot ini bot terpisah dari AetherDL (token berbeda).
- Testing dulu di server `1546177569118752819` (Especially for bot testing).
- Kalau sudah sesuai, ganti `TEST_GUILD_ID` ke server utama (`asdaw`, 1382229810335453206) lalu restart bot.
- Voice lewat egress proxy (proxy-preload.js, sama seperti AetherDL).
