const { 
    Client, 
    GatewayIntentBits, 
    REST, 
    Routes, 
    SlashCommandBuilder, 
    ActionRowBuilder, 
    ButtonBuilder, 
    ButtonStyle, 
    AttachmentBuilder,
    ActivityType,
    MessageFlags
} = require('discord.js');

const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { exec, execFile } = require('child_process');

const BOT_TOKEN = process.env.BOT_TOKEN || process.env.DISCORD_TOKEN || process.env.TOKEN || '';
const CLIENT_ID = '1555997672094302278';

// yt-dlp lokal (bin/yt-dlp), fallback ke yang ada di PATH
const YTDLP = (() => {
    const local = path.join(__dirname, 'bin', 'yt-dlp');
    const localExe = path.join(__dirname, 'bin', 'yt-dlp.exe');
    if (fs.existsSync(local)) return local;
    if (fs.existsSync(localExe)) return localExe;
    return 'yt-dlp';
})();

// JS runtime buat yt-dlp menyelesaikan challenge YouTube (EJS). Tanpa
// runtime, sebagian format hilang — di Altare (bin cuma yt-dlp, tanpa
// deno) probe bv* Shorts gagal total 2026-12-23 dan hasilnya jatuh ke
// foto thumbnail, padahal probe yang sama jalan di VM lokal. Deno di
// bin/ kalau ada; kalau tidak, pakai Node yang menjalankan bot ini
// sendiri (process.execPath — di Altare Node selalu ada karena bot-nya
// jalan pakai Node), jadi tidak perlu binary tambahan.
const DENO = path.join(__dirname, 'bin', 'deno');
const jsRuntimeArgs = [
    ...(fs.existsSync(DENO)
        ? ['--js-runtimes', `deno:${DENO}`]
        : ['--js-runtimes', `node:${process.execPath}`]),
    // IP Altare kena cek bot YouTube ("Sign in to confirm you're not a
    // bot", log 2026-12-23 14:13) pada client default; mweb sempat
    // ngasih format buat Shorts, tapi video biasa tetap kena blokir
    // 2026-12-24 23:46 (403 + sign-in, crash.log). Client lain
    // (android_vr/tv/ios) ditambah sebagai fallback berikutnya;
    // default tetap pertama biar resolusi asli kepakai kalau lolos.
    // PO token provider bgutil jalan lokal di app ini (folder pot/,
    // port 4416, keputusan ir 2026-12-25): tanpa PO token format
    // YouTube kosong semua di IP Altare walau cookies diterima.
    // Plugin yt-dlp ada di plugins/bgutil-plugin.zip. Urutan penting:
    // extractor-args bgutil dulu, youtube player_client terakhir,
    // karena yang terakhir yang kepakai (probe matriks 2026-12-25
    // 16:35 urutan ini download OK, urutan kebalik FAIL terus).
    // Client mweb tunggal: daftar client gagal download, tv error
    // "page needs to be reloaded" ngeracunin ekstraksi.
    ...(fs.existsSync(path.join(__dirname, 'plugins'))
        ? ['--plugin-dirs', path.join(__dirname, 'plugins'),
           '--extractor-args', 'youtubepot-bgutilhttp:base_url=http://127.0.0.1:4416']
        : []),
    '--extractor-args', 'youtube:player_client=default',
    // n challenge solver (yt-dlp-ejs) tidak ada di Altare: verbose
    // probe 2026-12-25 17:00 "n challenge solving failed, only
    // images available". Izinkan yt-dlp ambil solver dari GitHub.
    '--remote-components', 'ejs:github',
    // Cookies akun cadangan buat lolos cek bot YouTube di IP Altare
    // (keputusan ir 2026-12-24). File cookies.txt di root app, TIDAK
    // di-commit ke GitHub. Kalau file tidak ada, argumen tidak dipakai.
    ...(fs.existsSync(path.join(__dirname, 'cookies.txt'))
        ? ['--cookies', path.join(__dirname, 'cookies.txt')]
        : []),
];

// Situs yang boleh diproses bot (mencegah bot mendownload link web sembarangan)
const supportedDomains = ['tiktok.com', 'instagram.com', 'youtube.com', 'youtu.be', 'twitter.com', 'x.com', 'facebook.com', 'fb.watch', 'reddit.com', 'redd.it', 'pinterest.com', 'pin.it'];
// ID pesan yang sudah diproses — cegah proses ganda (mis. pesan masuk
// bersamaan dengan scan catch-up setelah restart).
const handledMessageIds = new Set();


// Tombol link Discord maksimal 512 karakter — URL CDN (IG scontent /
// googlevideo) sering 800+ karakter dan bikin crash 50035 kalau dipaksa
// jadi tombol. Pakai URL sumber (pendek) sebagai fallback, atau tanpa tombol.
function safeLinkRow(label, url, fallbackUrl) {
    const pick = [url, fallbackUrl].find((u) => typeof u === 'string' && u.length > 0 && u.length <= 512);
    if (!pick) return null;
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(pick)
    );
}

// Perpendek URL panjang (CDN IG/YT sering 800+ karakter) supaya bisa jadi
// tombol download — is.gd dulu, tinyurl cadangan, kalau dua-duanya gagal
// kembalikan null (nanti tombol pakai URL sumber).
async function shortenUrl(longUrl) {
    const apis = [
        `https://is.gd/create.php?format=simple&url=${encodeURIComponent(longUrl)}`,
        `https://tinyurl.com/api-create.php?url=${encodeURIComponent(longUrl)}`,
    ];
    for (const api of apis) {
        try {
            const res = await fetch(api, {
                headers: { 'User-Agent': 'Mozilla/5.0' },
                signal: AbortSignal.timeout(10000),
            });
            const text = (await res.text()).trim();
            if (res.ok && /^https?:\/\/\S+$/.test(text) && text.length <= 100) return text;
        } catch (e) {}
    }
    return null;
}

// Batas file Discord server ini: 25MB (bukan 10MB — angka 10MB sudah
// kedaluwarsa; dibuktikan 2026-11-17 dengan upload file 11,7MB yang
// diterima Discord). Video resolusi asli di bawah itu langsung dikirim
// sebagai file ke pesan; di atas itu kirim tombol link buat download web.
const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
// Video asli tidak mungkin sekecil ini — di bawah ini pasti halaman error
// (kasus 2026-12-13: CDN TikTok balas 403 + HTML 425 byte, Discord
// men-download persis itu dan user dapat video.mp4 425 byte).
const MIN_VIDEO_BYTES = 10 * 1024;

// Ukuran file dari URL remote (HEAD, fallback Range) — null kalau tidak bisa.
async function getRemoteSize(url) {
    try {
        let res = await fetch(url, {
            method: 'HEAD',
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(10000),
        });
        const len = res.headers.get('content-length');
        if (len) return parseInt(len, 10);
        res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0', Range: 'bytes=0-0' },
            signal: AbortSignal.timeout(10000),
        });
        const cr = res.headers.get('content-range');
        if (cr) {
            const total = cr.split('/')[1];
            if (total) return parseInt(total, 10);
        }
    } catch (e) {}
    return null;
}

// Kirim video resolusi asli dengan aturan yang sama di semua platform:
// <= 25MB sebagai file langsung di pesan (+ tombol download),
// > 25MB hanya tombol link (diperpendek) buat download lewat web.
// `send` = fungsi kirim pesan, `cleanup` = hapus pesan loading / reply.
// Logo + nama + warna platform asal link — ditampilkan di bagian ATAS
// hasil (embed author), supaya kelihatan link ORI dari mana (logo IG,
// TikTok, YouTube, X, dst). UI hasil tetap sama untuk semua platform,
// yang beda cuma logo/nama/warna di atasnya. Logo diambil dari favicon
// resmi tiap platform (Google favicon service, PNG).
function getPlatformInfo(url) {
    const u = (url || '').toLowerCase();
    const fav = (domain) => `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
    if (u.includes('tiktok.com')) return { name: 'TikTok', logo: fav('tiktok.com'), color: 0xFE2C55 };
    if (u.includes('instagram.com')) return { name: 'Instagram', logo: fav('instagram.com'), color: 0xE1306C };
    if (u.includes('youtube.com') || u.includes('youtu.be')) return { name: 'YouTube', logo: fav('youtube.com'), color: 0xFF0000 };
    if (u.includes('x.com') || u.includes('twitter.com')) return { name: 'X', logo: fav('x.com'), color: 0xFFFFFF };
    if (u.includes('facebook.com') || u.includes('fb.watch')) return { name: 'Facebook', logo: fav('facebook.com'), color: 0x1877F2 };
    if (u.includes('reddit.com') || u.includes('redd.it')) return { name: 'Reddit', logo: fav('reddit.com'), color: 0xFF4500 };
    if (u.includes('pinterest.com') || u.includes('pin.it')) return { name: 'Pinterest', logo: fav('pinterest.com'), color: 0xE60023 };
    return { name: 'Video', logo: fav('discord.com'), color: 0x5865F2 };
}

// Link ORI versi bersih: buang parameter tracking/share yang bikin URL
// TikTok dll panjang banget (2026-12-24, request ir). Path-nya tetap
// postingan yang sama; YouTube/Facebook watch tetap bawa id videonya.
function canonicalMediaUrl(raw) {
    try {
        const u = new URL(raw);
        const host = u.hostname.replace(/^www\./, '');
        if (host.includes('youtube.com')) {
            const v = u.searchParams.get('v');
            if (v) return `https://www.youtube.com/watch?v=${v}`;
        }
        if (host.includes('facebook.com') && u.pathname.startsWith('/watch')) {
            const v = u.searchParams.get('v');
            if (v) return `https://www.facebook.com/watch/?v=${v}`;
        }
        return u.origin + u.pathname;
    } catch (e) { return raw; }
}

// Tampilan pendek tapi tetap klik ke link ORI: masked link Discord.
function shortOriginalLink(raw) {
    return `[Original link](${canonicalMediaUrl(raw)})`;
}

// Embed header hasil: logo + nama platform di atas, link ORI di deskripsi
// dalam bentuk masked link pendek (bukan URL mentah yang panjang).
function platformEmbed(targetUrl, description) {
    const p = getPlatformInfo(targetUrl);
    let desc = String(description || '');
    desc = desc.split(`<${targetUrl}>`).join(shortOriginalLink(targetUrl));
    if (desc === targetUrl) desc = shortOriginalLink(targetUrl);
    return { author: { name: p.name, icon_url: p.logo }, description: desc, color: p.color };
}

// Cek URL video SEBELUM di-attach — tapi JANGAN download videonya di bot:
// validasi cuma dari header + masa berlaku URL + byte pertama body:
// - `expire=` sudah lewat -> URL mati, jangan attach.
// - HEAD 200 + content-type bukan video (mis. audio/mpeg, text/html) ->
//   jangan attach (pernah: URL musik / halaman error).
// - HEAD 200 tapi content-length mungil (<10KB) -> halaman error.
// - HEAD 403/503 / tidak bisa dicek dari VM -> coba Range GET bytes=0-1023:
//   status >=400 -> URL mati (2026-12-13: URL CDN TikTok dari yt-dlp
//   balas 403 + HTML 425 byte ke bot DAN ke Discord — attach URL seperti
//   itu = user dapat video.mp4 425 byte); content-type bukan video ->
//   mati; body diawali '<' (HTML/XML) -> mati; total ukuran mungil ->
//   mati; 206 / content-type video -> URL bagus.
// - Range GET gagal total (network) -> { unknown }: sendVideo coba
//   download lokal via yt-dlp dulu, attach URL cuma jadi jalan terakhir.
// (2026-11-30: validasi download-penuh sempat menolak video bagus karena
// VM dapat 403 dari CDN TikTok — user tes link malah tidak dapat hasil.)
// - TAPI (2026-12-05): URL yt-dlp fallback TikTok yang 403 dari VM ternyata
//   403 juga dari Discord -> ke-attach file error 425 byte. Untuk jalur
//   fallback (strict=true), HEAD tidak-ok = invalid, kirim tombol saja.
// 2026-12-07: fix 504 byte dari Adan, bridge #281 — HEAD dari VM sering
// 503 padahal video bagus (HEAD 503 tapi GET 200 video/mp4 21 MB).
// 2026-12-13: 425 byte keulang lewat fallback yt-dlp saat TikWM limit —
// URL CDN hasil --get-url tidak bisa di-fetch Discord (403), tapi yt-dlp
// sendiri bisa download file aslinya, jadi sendVideo sekarang download
// lokal kalau URL tidak layak attach.)
async function checkVideoUrl(videoUrl, strict = false) {
    try {
        const u = new URL(videoUrl);
        const exp = u.searchParams.get('expire');
        if (exp && Date.now() / 1000 > parseInt(exp, 10)) {
            return { invalid: true, reason: 'URL kedaluwarsa' };
        }
    } catch (e) {}
    const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };
    try {
        const res = await fetch(videoUrl, {
            method: 'HEAD',
            headers: UA,
            signal: AbortSignal.timeout(10000),
        });
        if (res.ok) {
            const ctype = (res.headers.get('content-type') || '').toLowerCase();
            if (ctype && !ctype.startsWith('video/') && ctype !== 'application/octet-stream') {
                return { invalid: true, reason: `content-type ${ctype}` };
            }
            const len = res.headers.get('content-length');
            if (len && parseInt(len, 10) > MAX_ATTACH_BYTES) return { tooBig: true, size: parseInt(len, 10) };
            if (len && parseInt(len, 10) < MIN_VIDEO_BYTES) return { invalid: true, reason: `ukuran mungil ${len} byte (HEAD)` };
            return { ok: true };
        } else if (strict) {
            // Jalur fallback: URL yang ditolak server (mis. 403) terbukti
            // ditolak juga oleh Discord -> jangan attach file error.
            return { invalid: true, reason: `HTTP ${res.status}` };
        }
        // HEAD tidak ok (mis. 403/503 dari VM) -> bukan bukti URL mati;
        // lanjut ke Range GET di bawah sebelum memutuskan attach.
    } catch (e) {
        // HEAD gagal (network/timeout) -> lanjut ke Range GET di bawah.
    }
    try {
        const res = await fetch(videoUrl, {
            headers: { ...UA, Range: 'bytes=0-1023' },
            signal: AbortSignal.timeout(10000),
        });
        // Status error = URL mati buat siapa pun yang fetch polos,
        // termasuk Discord (kasus 425 byte 2026-12-13). Jangan attach.
        if (res.status >= 400) {
            try { await res.body?.cancel(); } catch (e) {}
            return { invalid: true, reason: `Range GET status ${res.status}` };
        }
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (ctype && !ctype.startsWith('video/') && ctype !== 'application/octet-stream') {
            try { await res.body?.cancel(); } catch (e) {}
            return { invalid: true, reason: `content-type ${ctype} (Range GET)` };
        }
        // Total ukuran dari content-range (206) / content-length (200).
        let total = null;
        const cr = res.headers.get('content-range');
        if (cr && cr.includes('/')) total = parseInt(cr.split('/')[1], 10);
        if (!total && res.status === 200) {
            const len = res.headers.get('content-length');
            if (len) total = parseInt(len, 10);
        }
        if (total && total < MIN_VIDEO_BYTES) {
            try { await res.body?.cancel(); } catch (e) {}
            return { invalid: true, reason: `ukuran mungil ${total} byte (Range GET)` };
        }
        if (total && total > MAX_ATTACH_BYTES) {
            try { await res.body?.cancel(); } catch (e) {}
            return { tooBig: true, size: total };
        }
        // Baca byte pertama: halaman error diawali '<' (HTML/XML),
        // video mp4 tidak. Body dibatalkan setelah chunk pertama.
        try {
            const reader = res.body?.getReader();
            if (reader) {
                const { value } = await reader.read();
                try { await reader.cancel(); } catch (e) {}
                if (value && value.length > 0) {
                    const head = Buffer.from(value.slice(0, 64)).toString('utf8').trimStart();
                    if (head.startsWith('<')) {
                        return { invalid: true, reason: 'body HTML/XML, bukan video' };
                    }
                }
            }
        } catch (e) {}
        if (res.status === 206 || ctype.startsWith('video/') || ctype === 'application/octet-stream') {
            return { ok: true };
        }
        // Range GET tanpa content-type / status tak meyakinkan -> unknown,
        // sendVideo coba download lokal dulu sebelum attach URL.
        return { unknown: true };
    } catch (e) {
        // Range GET gagal total (network/timeout) -> unknown, bukan ok.
        return { unknown: true };
    }
}

async function sendVideo({ captionText, videoUrl, sourceUrl, send, cleanup, strict = false }) {
    const size = await getRemoteSize(videoUrl);
    const short = await shortenUrl(videoUrl);
    const row = safeLinkRow('View / Download Link', short, sourceUrl);
    const components = row ? [row] : [];
    const embed = platformEmbed(sourceUrl, captionText);
    let ok = false;
    let degraded = false;
    let sentMsg = null;
    try {
        if (size !== null && size > MAX_ATTACH_BYTES) {
            // Video HD/gede di atas batas attach: tombol itu wajar,
            // bukan error — jangan ditandai degraded (aturan user
            // 2026-12-15), tidak dihapus/dikirim ulang.
            sentMsg = await send({ embeds: [embed], components });
            ok = true;
        } else {
            // Cek ringan dulu; kalau lolos, attach URL-nya langsung dan
            // biarkan Discord yang download. Kalau URL tidak layak attach
            // (invalid/unknown/ukuran mungil), JANGAN attach URL itu —
            // Discord akan men-download halaman errornya (425 byte,
            // 2026-12-13). Download file aslinya lokal via yt-dlp dari
            // link sumber, lalu attach file lokalnya.
            const check = (size !== null && size < MIN_VIDEO_BYTES)
                ? { invalid: true, reason: `ukuran mungil ${size} byte` }
                : await checkVideoUrl(videoUrl, strict);
            if (check.tooBig) {
                sentMsg = await send({ embeds: [embed], components });
                ok = true;
            } else if (check.ok) {
                const attachment = new AttachmentBuilder(videoUrl, { name: 'video.mp4' });
                await send({ embeds: [embed], files: [attachment], components });
                ok = true;
            } else {
                console.error('sendVideo: URL tidak layak attach, download lokal via yt-dlp:', check.reason || 'unknown', '|', sourceUrl);
                const local = await ytdlpDownloadLocal(sourceUrl);
                if (local && local.size <= MAX_ATTACH_BYTES) {
                    // Tombol diarahkan ke link sumber: URL CDN-nya mati.
                    const srcRow = safeLinkRow('View / Download Link', sourceUrl);
                    const attachment = new AttachmentBuilder(local.file, { name: 'video.mp4' });
                    await send({ embeds: [embed], files: [attachment], components: srcRow ? [srcRow] : [] });
                    ok = true;
                } else if (local) {
                    // Di atas batas Discord: upload ke file hosting,
                    // tombol ke sana (pola yang sama seperti /usemp3 besar).
                    const hostUrl = await uploadToHost(local.file);
                    if (hostUrl) {
                        const hostRow = safeLinkRow('View / Download Link', hostUrl, sourceUrl);
                        const sizeMB = (local.size / 1048576).toFixed(0);
                        await send({ embeds: [platformEmbed(sourceUrl, `${captionText}\n📹 ${sizeMB}MB\n⬇️ Download: ${hostUrl}`)], components: hostRow ? [hostRow] : [] });
                        ok = true;
                    }
                }
                if (local) fs.rmSync(local.tempDir, { recursive: true, force: true });
                if (!ok && check.unknown) {
                    // Download lokal gagal + URL tidak terverifikasi:
                    // attach URL jadi jalan terakhir (perilaku lama).
                    const attachment = new AttachmentBuilder(videoUrl, { name: 'video.mp4' });
                    await send({ embeds: [embed], files: [attachment], components });
                    ok = true;
                } else if (!ok) {
                    // URL terbukti mati + download lokal gagal: tombol ke
                    // link sumber saja, jangan kirim file palsu.
                    const srcRow = safeLinkRow('View / Download Link', sourceUrl);
                    sentMsg = await send({ embeds: [embed], components: srcRow ? [srcRow] : [] });
                    ok = true; degraded = true;
                }
            }
        }
    } catch (err) {
        // Gagal kirim file (mis. ternyata di atas batas) — fallback ke link
        try { sentMsg = await send({ embeds: [embed], components }); ok = true; degraded = true; } catch (e) {}
    }
    if (cleanup) { try { await cleanup(); } catch (e) {} }
    // Hasil degraded (cuma embed+tombol) dikembalikan sebagai objek
    // supaya pemanggil bisa menghapus pesan itu kalau kirim ulang berhasil.
    return degraded ? { degraded: true, message: sentMsg } : ok;
}


// Download URL video (mis. TikWM hdplay) ke file lokal + verifikasi
// ukuran/byte pertama, supaya halaman error tidak pernah terkirim
// sebagai video.mp4. Return { file, tempDir, size } atau null.
async function downloadUrlToFile(url) {
    const tmpDir = path.join(__dirname, `temp_video_${Date.now()}`);
    try {
        const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(120000),
        });
        if (!res.ok) return null;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < MIN_VIDEO_BYTES || buf.length > HOST_MAX_BYTES) return null;
        if (buf.subarray(0, 64).toString('utf8').trimStart().startsWith('<')) return null;
        fs.mkdirSync(tmpDir, { recursive: true });
        const file = path.join(tmpDir, 'video.mp4');
        fs.writeFileSync(file, buf);
        return { file, tempDir: tmpDir, size: buf.length };
    } catch (e) {
        console.error('downloadUrlToFile gagal:', e.message);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (err) {}
        return null;
    }
}

// Jalur utama video (aturan user 2026-12-14: WAJIB resolusi asli,
// semua platform). Download format terbaik via yt-dlp ke file lokal,
// attach kalau <=25MB, upload ke file hosting kalau di atasnya.
// URL CDN (TikWM / --get-url) cuma jadi fallback kalau download lokal
// gagal — URL itu sering resolusi lebih rendah (TikTok 540p, YT 360p).
// Return true kalau terkirim.
async function sendOriginalVideo({ captionText, sourceUrl, send, cleanup, fallbackUrl }) {
    const embed = platformEmbed(sourceUrl, captionText);
    const finish = async () => { if (cleanup) { try { await cleanup(); } catch (e) {} } };
    // Kirim file lokal: attach kalau <=25MB, upload hosting kalau di atasnya.
    const trySendFile = async (local, name = 'video.mp4') => {
        try {
            if (local.size <= MAX_ATTACH_BYTES) {
                const row = safeLinkRow('View / Download Link', sourceUrl);
                const attachment = new AttachmentBuilder(local.file, { name });
                await send({ embeds: [embed], files: [attachment], components: row ? [row] : [] });
                return true;
            }
            const hostUrl = await uploadToHost(local.file);
            if (hostUrl) {
                const row = safeLinkRow('View / Download Link', hostUrl, sourceUrl);
                const sizeMB = (local.size / 1048576).toFixed(0);
                await send({ embeds: [platformEmbed(sourceUrl, `${captionText}\n📹 ${sizeMB}MB\n⬇️ Download: ${hostUrl}`)], components: row ? [row] : [] });
                return true;
            }
        } catch (err) {
            console.error('sendOriginalVideo gagal kirim file:', err.message);
        }
        return false;
    };
    const attemptFile = async () => {
        const local = await ytdlpDownloadLocal(sourceUrl);
        if (local) {
            const sent = await trySendFile(local);
            fs.rmSync(local.tempDir, { recursive: true, force: true });
            if (sent) return true;
        }
        if (fallbackUrl) {
            // yt-dlp gagal sesaat (kasus 2026-12-15: video 485KB cuma
            // jadi embed+tombol) — ambil file dari URL fallback
            // (TikWM hdplay) ke lokal, verifikasi, attach/host.
            const fbFile = await downloadUrlToFile(fallbackUrl);
            if (fbFile) {
                const ext = (fallbackUrl.split('?')[0].match(/\.(gif|jpe?g|png|webp)$/i) || [])[1];
                const sent = await trySendFile(fbFile, ext ? `media.${ext.toLowerCase()}` : 'video.mp4');
                fs.rmSync(fbFile.tempDir, { recursive: true, force: true });
                if (sent) return true;
            }
        }
        return false;
    };
    if (await attemptFile()) { await finish(); return true; }
    if (fallbackUrl) {
        const res = await sendVideo({ captionText, videoUrl: fallbackUrl, sourceUrl, send, cleanup });
        if (res && res.degraded) {
            // Aturan user 2026-12-15: hasil error (embed+tombol) jangan
            // dibiarkan — coba kirim ulang yang benar, lalu hapus pesan
            // errornya. Kalau kirim ulang tetap gagal, pesan tombol
            // dipertahankan supaya user tetap punya link-nya.
            console.error('sendOriginalVideo degraded, kirim ulang:', sourceUrl);
            await new Promise(r => setTimeout(r, 5000));
            if (await attemptFile()) {
                if (res.message) { try { await res.message.delete(); } catch (e) {} }
                return true;
            }
            return true;
        }
        return !!res;
    }
    await finish();
    return false;
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

// --- STATUS LIMIT TIKWM (server TikTok) ---
// TikWM gratis dibatasi 10000 request/hari. Kalau kena limit, link TikTok
// tidak bisa diproses — beri tahu user di channel (sekali saja), dan beri
// tahu lagi saat sudah bisa (probe berkala tiap 10 menit + saat ada link
// TikTok yang berhasil). State disimpan di file supaya pengumuman tidak
// dobel walau bot restart (bot restart tiap ~10 menit).
const TIKWM_STATE_FILE = path.join(__dirname, 'tikwm-state.json');
let tikwmState = { limited: false, announced: false, channelId: null, probeOkStreak: 0, limitMsgId: null, recoveredMsgId: null, recoveredMsgTs: null, recoveredChannelId: null };
try {
    const parsed = JSON.parse(fs.readFileSync(TIKWM_STATE_FILE, 'utf8'));
    if (parsed && typeof parsed.limited === 'boolean') {
        tikwmState = { limited: parsed.limited, announced: !!parsed.announced, channelId: parsed.channelId || null, probeOkStreak: parsed.probeOkStreak || 0, limitMsgId: parsed.limitMsgId || null, recoveredMsgId: parsed.recoveredMsgId || null, recoveredMsgTs: parsed.recoveredMsgTs || null, recoveredChannelId: parsed.recoveredChannelId || null };
    }
} catch (e) {}
function saveTikwmState() {
    try { fs.writeFileSync(TIKWM_STATE_FILE, JSON.stringify(tikwmState)); } catch (e) {}
}
// Hapus satu pesan bot berdasarkan channel + message id (best-effort:
// pesan sudah dihapus / tidak ada akses -> abaikan).
async function deleteMessageById(channelId, messageId) {
    if (!channelId || !messageId) return;
    try {
        const ch = await client.channels.fetch(channelId);
        const msg = await ch.messages.fetch(messageId);
        await msg.delete();
    } catch (e) {}
}
async function announceTikwmLimit(channel) {
    if (!channel || tikwmState.announced) return false;
    tikwmState.limited = true;
    tikwmState.announced = true;
    tikwmState.channelId = channel.id;
    saveTikwmState();
    try {
        const msg = await channel.send('⏳ TikTok downloads are temporarily unavailable — daily limit reached. Links will be queued and processed automatically once service resumes.');
        if (msg && msg.id) {
            tikwmState.limitMsgId = msg.id;
            saveTikwmState();
        }
    } catch (e) {}
    return true;
}
async function announceTikwmRecovered(channel) {
    if (!tikwmState.limited) return;
    const wasAnnounced = tikwmState.announced;
    const oldLimitMsgId = tikwmState.limitMsgId || null;
    const oldLimitChannelId = tikwmState.channelId || (channel && channel.id) || null;
    tikwmState = { limited: false, announced: false, channelId: null, probeOkStreak: 0, limitMsgId: null, recoveredMsgId: null, recoveredMsgTs: null, recoveredChannelId: null };
    saveTikwmState();
    // Hapus pesan hourglass pengumuman limit (best-effort) supaya channel
    // tidak penuh pesan status yang sudah kedaluwarsa.
    if (wasAnnounced) await deleteMessageById(oldLimitChannelId, oldLimitMsgId);
    // Kalau limitnya tidak pernah diumumkan, jangan umumkan "udah bisa"
    // juga — user tidak pernah tahu sempat limit.
    if (wasAnnounced && channel) {
        try {
            const msg = await channel.send('✅ TikTok downloads are back online. Feel free to send TikTok links as usual.');
            if (msg && msg.id) {
                tikwmState.recoveredMsgId = msg.id;
                tikwmState.recoveredMsgTs = Date.now();
                tikwmState.recoveredChannelId = channel.id;
                saveTikwmState();
                // Hapus pesan "udah bisa" setelah 30 menit (best-effort).
                // Kalau bot restart sebelum timer jalan, sapuan backstop
                // di probeTikwm yang menghapusnya.
                setTimeout(async () => {
                    try {
                        if (tikwmState.recoveredMsgId !== msg.id) return;
                        await deleteMessageById(channel.id, msg.id);
                    } catch (e) {}
                    if (tikwmState.recoveredMsgId === msg.id) {
                        tikwmState.recoveredMsgId = null;
                        tikwmState.recoveredMsgTs = null;
                        tikwmState.recoveredChannelId = null;
                        saveTikwmState();
                    }
                }, 30 * 60 * 1000);
            }
        } catch (e) {}
    }
    // Proses link yang sempat antri selama limit.
    await processTikwmQueue();
}
// Antrian link TikTok yang gagal karena limit — diproses otomatis begitu
// TikTok bisa lagi, jadi user tidak perlu kirim ulang linknya.
const TIKWM_QUEUE_FILE = path.join(__dirname, 'tikwm-queue.json');
const TIKWM_QUEUE_MAX = 50;
function loadTikwmQueue() {
    try {
        const parsed = JSON.parse(fs.readFileSync(TIKWM_QUEUE_FILE, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
}
function saveTikwmQueue(queue) {
    try { fs.writeFileSync(TIKWM_QUEUE_FILE, JSON.stringify(queue)); } catch (e) {}
}
function queueTikwmLink(entry) {
    const queue = loadTikwmQueue();
    // Jangan duplikat link yang sama di channel yang sama.
    if (queue.some(q => q.url === entry.url && q.channelId === entry.channelId)) return false;
    if (queue.length >= TIKWM_QUEUE_MAX) queue.shift();
    queue.push({ ...entry, ts: Date.now() });
    saveTikwmQueue(queue);
    return true;
}
// Proses antrian begitu TikTok pulih: download tiap link lalu kirim ke
// channel asalnya sambil mention user yang kirim. Berhenti kalau limit
// ternyata masih aktif (sisanya tetap di antrian).
async function processTikwmQueue() {
    let queue = loadTikwmQueue();
    if (!queue.length) return;
    const now = Date.now();
    queue = queue.filter(q => now - (q.ts || 0) < 24 * 60 * 60 * 1000);
    saveTikwmQueue(queue);
    if (!queue.length) return;
    for (const item of [...queue]) {
        let channel = null;
        try { channel = await client.channels.fetch(item.channelId); } catch (e) {}
        if (!channel) {
            queue = queue.filter(q => q !== item);
            saveTikwmQueue(queue);
            continue;
        }
        const mention = item.userId ? `<@${item.userId}> ` : '';
        if (item.kind === 'usemp3') {
            const result = await getAudio(item.url);
            if (!result.success && result.limited) return;
            queue = queue.filter(q => q !== item);
            saveTikwmQueue(queue);
            if (result.success) {
                try {
                    const dlUrl = result.url || item.url;
                    const row = safeLinkRow('View / Download MP3', dlUrl, item.url);
                    if (result.file) {
                        const attachment = new AttachmentBuilder(result.file, { name: result.fileName || 'audio.mp3' });
                        await channel.send({ content: `${mention}Here's your queued TikTok audio:`, embeds: [platformEmbed(item.url, item.url)], files: [attachment], components: row ? [row] : [] });
                        if (result.tempDir) fs.rmSync(result.tempDir, { recursive: true, force: true });
                    } else {
                        const attachment = new AttachmentBuilder(result.url, { name: 'audio.mp3' });
                        await channel.send({ content: `${mention}Here's your queued TikTok audio:`, embeds: [platformEmbed(item.url, item.url)], files: [attachment], components: row ? [row] : [] });
                    }
                } catch (e) {}
            }
            continue;
        }
        if (item.kind === 'picture') {
            const result = await getTikTok(item.url);
            if (!result.success && result.limited) return;
            queue = queue.filter(q => q !== item);
            saveTikwmQueue(queue);
            if (result.success && !result.isVideo && result.urls.length > 0) {
                try {
                    const attachments = result.urls.slice(0, 10).map((url, i) => new AttachmentBuilder(url, { name: `foto_${i + 1}.jpg` }));
                    await channel.send({ content: `${mention}Here are your queued TikTok pictures:`, embeds: [platformEmbed(item.url, item.url)], files: attachments });
                } catch (e) {}
            }
            continue;
        }
        const result = await getTikTok(item.url);
        if (!result.success && result.limited) return;
        queue = queue.filter(q => q !== item);
        saveTikwmQueue(queue);
        if (!result.success) {
            const fb = await getMultiMedia(item.url, false);
            if (fb.success) {
                try {
                    await sendOriginalVideo({
                        captionText: `${mention}${item.url}`,
                        sourceUrl: item.url,
                        fallbackUrl: fb.url,
                        send: (msg) => channel.send(msg),
                        cleanup: () => {},
                    });
                } catch (e) {}
            }
            continue;
        }
        try {
            if (!result.isVideo) {
                if (result.urls.length === 1) {
                    const renderData = await renderSingleTikTokSlide(result.urls[0], result.audioUrl, `queue-${Date.now()}`);
                    const attachment = new AttachmentBuilder(renderData.outputPath, { name: 'slide_video.mp4' });
                    await channel.send({ content: `${mention}Here's your queued TikTok:`, embeds: [platformEmbed(item.url, item.url)], files: [attachment] });
                    fs.rmSync(renderData.tempDir, { recursive: true, force: true });
                } else if (result.urls.length > 1) {
                    const attachments = result.urls.slice(0, 10).map((url, i) => new AttachmentBuilder(url, { name: `foto_${i + 1}.jpg` }));
                    await channel.send({ content: `${mention}Here's your queued TikTok:`, embeds: [platformEmbed(item.url, item.url)], files: attachments });
                }
            } else {
                await sendOriginalVideo({
                    captionText: `${mention}${item.url}`,
                    sourceUrl: item.url,
                    fallbackUrl: result.url,
                    send: (msg) => channel.send(msg),
                    cleanup: () => {},
                });
            }
        } catch (e) {}
    }
}
// Probe ringan (1 request) ke TikWM untuk tahu limit sudah reset atau
// belum — dipakai saat startup + sweep berkala. Link probe: video TikTok
// yang sudah dikenal (bukan link user).
const TIKWM_PROBE_URL = 'https://vt.tiktok.com/ZSsUkn8p7/';
async function probeTikwm() {
    // Backstop: hapus pesan "udah bisa" yang umurnya sudah >= 30 menit
    // (mis. bot restart sebelum setTimeout di announceTikwmRecovered
    // jalan). Probe jalan tiap 10 menit + saat startup, jadi penghapusan
    // tetap jalan walau bot restart.
    if (tikwmState.recoveredMsgId && tikwmState.recoveredMsgTs && Date.now() - tikwmState.recoveredMsgTs >= 30 * 60 * 1000) {
        const msgId = tikwmState.recoveredMsgId;
        await deleteMessageById(tikwmState.recoveredChannelId, msgId);
        if (tikwmState.recoveredMsgId === msgId) {
            tikwmState.recoveredMsgId = null;
            tikwmState.recoveredMsgTs = null;
            tikwmState.recoveredChannelId = null;
            saveTikwmState();
        }
    }
    try {
        const res = await fetch(`https://tikwm.com/api/?url=${encodeURIComponent(TIKWM_PROBE_URL)}&hd=1`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(15000),
        });
        const data = await res.json();
        if (data.code === 0) {
            // TikWM kadang lolos 1 request padahal limit masih aktif
            // (pernah: probe sukses lalu link user tetap -1) — umumkan
            // pulih hanya kalau 2 probe beruntun berhasil (10 menit
            // berjarak), bukan dari 1 sukses saja.
            tikwmState.probeOkStreak = (tikwmState.probeOkStreak || 0) + 1;
            saveTikwmState();
            if (tikwmState.limited && tikwmState.probeOkStreak >= 2) {
                let ch = null;
                if (tikwmState.channelId) {
                    try { ch = await client.channels.fetch(tikwmState.channelId); } catch (e) {}
                }
                if (ch) await announceTikwmRecovered(ch);
                else { tikwmState = { limited: false, announced: false, channelId: null, probeOkStreak: 0, limitMsgId: null, recoveredMsgId: null, recoveredMsgTs: null, recoveredChannelId: null }; saveTikwmState(); }
            }
            return true;
        }
        if (data.code === -1) {
            if (!tikwmState.limited || tikwmState.probeOkStreak) { tikwmState.limited = true; tikwmState.probeOkStreak = 0; saveTikwmState(); }
            // Limit ketahuan dari probe: umumkan kalau sudah ada channel
            // yang tercatat (dari pengumuman / link sebelumnya).
            if (!tikwmState.announced && tikwmState.channelId) {
                try {
                    const ch = await client.channels.fetch(tikwmState.channelId);
                    if (ch) await announceTikwmLimit(ch);
                } catch (e) {}
            }
            return false;
        }
        return null;
    } catch (e) { return null; }
}

// Log crash/boot ke file (2026-12-24): console Altare cuma nyimpen boot
// terakhir, jadi penyebab bot mati 09:09-10:11 WIB hari itu tidak ketahuan.
// crash.log awet antar restart: tiap boot, uncaughtException, dan
// unhandledRejection dicatat dgn timestamp + stack + pemakaian memori,
// plus heartbeat terakhir dari proses sebelumnya biar kelihatan gap-nya.
const CRASH_LOG_FILE = path.join(__dirname, 'crash.log');
function appendCrashLog(type, detail) {
    try {
        const mem = process.memoryUsage();
        const mb = (n) => Math.round(n / 1024 / 1024) + 'MB';
        const stack = detail && detail.stack ? '\n' + detail.stack : '';
        const msg = detail instanceof Error ? detail.message : String(detail || '');
        fs.appendFileSync(CRASH_LOG_FILE, `[${new Date().toISOString()}] ${type} rss=${mb(mem.rss)} heap=${mb(mem.heapUsed)}/${mb(mem.heapTotal)} ${msg}${stack}\n`);
    } catch (e) {}
}

process.on('unhandledRejection', error => {
    console.error('Unhandled promise rejection:', error);
    appendCrashLog('unhandledRejection', error);
});

// Jangan sampai error client (mis. gagal kirim pesan) mematikan proses
client.on('error', (err) => console.error('Client error:', err.message));
client.on('shardError', (err) => console.error('Shard error:', err.message));
client.on('shardDisconnect', (event, shardId) => console.log(`Shard ${shardId} disconnect (code ${event.code}), discord.js akan reconnect otomatis.`));

// Bot crash berulang karena WebSocket gateway Discord timeout saat handshake
// (lewat proxy sandbox) — error 'error' di ws tidak tertangkap discord.js dan
// mematikan proses (sudah 3x: 14:36, 16:36, ~18:13 WIB 2026-11-17, user dapat
// "The application did not respond"). Tangkap di level proses: kalau error
// WebSocket, coba reconnect gateway (destroy + login ulang); kalau error lain,
// keluar supaya keepalive restart.
let wsReconnecting = false;
let wsReconnectAttempts = 0;
process.on('uncaughtException', (err) => {
    const msg = String((err && err.message) || err);
    console.error('uncaughtException:', msg);
    appendCrashLog('uncaughtException', err);
    const isWs = /websocket|handshake|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up/i.test(msg);
    // Bukan error WebSocket (bug di code) -> mati saja, biar keepalive restart.
    if (!isWs) { process.exit(1); return; }
    // Sudah ada reconnect yang jalan -> abaikan, jangan exit.
    // (Sebelumnya: error WS kedua saat reconnect langsung process.exit(1),
    // dan reconnect yang gagal sekali juga langsung exit — itu yang bikin
    // bot mati berulang. Sekarang reconnect diulang dengan backoff sampai bisa.)
    if (wsReconnecting) return;
    wsReconnecting = true;
    wsReconnectAttempts = 0;
    const tryReconnect = async () => {
        wsReconnectAttempts++;
        // Backoff: 5s, 10s, 20s, 30s, 30s, ... (maks 30 detik).
        const delay = Math.min(5000 * Math.pow(2, wsReconnectAttempts - 1), 30000);
        console.log(`WebSocket gateway error — mencoba reconnect #${wsReconnectAttempts} dalam ${delay / 1000} detik...`);
        await new Promise(r => setTimeout(r, delay));
        try { await client.destroy(); } catch (e) {}
        try {
            await client.login(BOT_TOKEN);
            wsReconnecting = false;
            wsReconnectAttempts = 0;
            console.log('Reconnect gateway berhasil.');
        } catch (e) {
            console.error('Reconnect gateway gagal:', e.message, '— coba lagi.');
            // Jangan exit; coba lagi sampai gateway bisa dijangkau.
            tryReconnect();
        }
    };
    tryReconnect();
});

// Update deskripsi command agar user tahu ini support banyak platform
const commands = [
    new SlashCommandBuilder()
        .setName('use')
        .setDescription('Unduh Video (TikTok, IG, YT, X, FB, dll)')
        .addStringOption(option => 
            option.setName('link')
                .setDescription('Masukkan link media')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('resolusi')
                .setDescription('Pilih resolusi video (kosongkan = otomatis)')
                .setRequired(false)
                .addChoices(
                    { name: '144p', value: '144' },
                    { name: '240p', value: '240' },
                    { name: '360p', value: '360' },
                    { name: '480p', value: '480' },
                    { name: '720p', value: '720' },
                    { name: '1080p', value: '1080' },
                    { name: '1440p', value: '1440' },
                    { name: '2160p (4K)', value: '2160' },
                )),

    new SlashCommandBuilder()
        .setName('usemp4')
        .setDescription('Unduh Video MP4 (TikTok, IG, YT, X, FB, dll)')
        .addStringOption(option => 
            option.setName('link')
                .setDescription('Masukkan link media')
                .setRequired(true))
        .addStringOption(option =>
            option.setName('resolusi')
                .setDescription('Pilih resolusi video (kosongkan = otomatis)')
                .setRequired(false)
                .addChoices(
                    { name: '144p', value: '144' },
                    { name: '240p', value: '240' },
                    { name: '360p', value: '360' },
                    { name: '480p', value: '480' },
                    { name: '720p', value: '720' },
                    { name: '1080p', value: '1080' },
                    { name: '1440p', value: '1440' },
                    { name: '2160p (4K)', value: '2160' },
                )),
    
    new SlashCommandBuilder()
        .setName('usemp3')
        .setDescription('Unduh Audio MP3 (TikTok, IG, YT, X, FB, dll)')
        .addStringOption(option => 
            option.setName('link')
                .setDescription('Masukkan link media')
                .setRequired(true)),

    new SlashCommandBuilder()
        .setName('picture')
        .setDescription('Download Pictures (TikTok photo slides, IG, etc.)')
        .addStringOption(option =>
            option.setName('link')
                .setDescription('Masukkan link media')
                .setRequired(true)),

    new SlashCommandBuilder()
        .setName('help')
        .setDescription('Panduan cara pakai AetherDL'),
].map(command => command.toJSON());

const rest = new REST({ version: '10' }).setToken(BOT_TOKEN);

async function registerCommands() {
    // Bersihkan command GLOBAL yang sudah usang (dulu /use & /usemp3
    // sempat terdaftar global dengan deskripsi lama TikTok-only).
    // Kalau tidak dihapus, Discord menampilkan /use dobel di autocomplete:
    // satu yang global (lama) + satu yang guild (baru). Bot ini hanya
    // pakai command guild, jadi global boleh dikosongkan.
    try {
        await rest.put(Routes.applicationCommands(CLIENT_ID), { body: [] });
        console.log('🧹 Command global usang dibersihkan (biar /use tidak dobel).');
    } catch (error) {
        console.error('❌ Gagal bersihkan command global:', error.code || error.message);
    }

    // Daftar ke SEMUA server tempat bot berada (bukan 1 ID hardcode) —
    // dulu hardcode ke guild 1382229810335453206 tempat bot tidak ada,
    // makanya selalu 50001 Missing Access.
    const guilds = [...client.guilds.cache.values()];
    if (guilds.length === 0) {
        console.log('⚠️ Bot belum ada di server manapun, slash command tidak didaftarkan.');
        return;
    }
    for (const guild of guilds) {
        try {
            await rest.put(
                Routes.applicationGuildCommands(CLIENT_ID, guild.id),
                { body: commands }
            );
            console.log(`✅ Slash Commands terdaftar di server: ${guild.name} (${guild.id})`);
        } catch (error) {
            console.error(`❌ Gagal daftar slash command di ${guild.name} (${guild.id}):`, error.code || error.message);
        }
    }
}

// --- FUNGSI DOWNLOAD & RENDER FFMPEG (KHUSUS TIKTOK) ---
async function downloadFile(url, filepath) {
    const response = await axios({ url, method: 'GET', responseType: 'stream' });
    return new Promise((resolve, reject) => {
        const writer = fs.createWriteStream(filepath);
        response.data.pipe(writer);
        writer.on('finish', resolve);
        writer.on('error', reject);
    });
}

async function renderSingleTikTokSlide(imageUrl, audioPathUrl, uniqueId) {
    return new Promise(async (resolve, reject) => {
        const tempDir = path.join(__dirname, `temp_${uniqueId}`);
        if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

        try {
            const audioUrl = audioPathUrl.startsWith('http') ? audioPathUrl : `https://tikwm.com${audioPathUrl}`;
            const audioPath = path.join(tempDir, 'audio.mp3');
            await downloadFile(audioUrl, audioPath);

            const imagePath = path.join(tempDir, 'img.jpg');
            await downloadFile(imageUrl, imagePath);

            const outputPath = path.join(tempDir, 'output.mp4');
            const ffmpegCmd = `ffmpeg -y -loop 1 -i "${imagePath}" -i "${audioPath}" -c:v libx264 -tune stillimage -c:a aac -b:a 192k -pix_fmt yuv420p -shortest "${outputPath}"`;

            exec(ffmpegCmd, (error) => {
                if (error) return reject(error);
                resolve({ outputPath, tempDir });
            });
        } catch (err) {
            reject(err);
        }
    });
}

// --- ENGINE 1: TIKTOK (TIKWM) ---
async function getTikTok(url) {
    try {
        const response = await fetch(`https://tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(30000),
        });
        
        const text = await response.text();
        let result;
        try { result = JSON.parse(text); } catch (jsonErr) { return { success: false }; }

        if (result.code !== 0) {
            console.error('TikWM failed:', result.code, result.msg);
            // code -1 = limit harian gratis (10000 request/hari)
            return { success: false, limited: result.code === -1 };
        }
        if (result.code === 0 && result.data) {
            let videoPath = result.data.hdplay || result.data.play;
            const fullVideoUrl = videoPath ? (videoPath.startsWith('http') ? videoPath : `https://tikwm.com${videoPath}`) : null;

            if (result.data.images && result.data.images.length > 0) {
                return { 
                    success: true, 
                    isVideo: false, 
                    urls: result.data.images,
                    videoUrl: fullVideoUrl,
                    audioUrl: result.data.music
                };
            }

            // Postingan FOTO tapi TikWM tidak mengembalikan gambarnya:
            // `play` di sini adalah URL musik latar (host ...-music...),
            // bukan video — jangan perlakukan sebagai video, nanti yang
            // ke-attach malah file audio / halaman error (pernah 425 byte).
            let playHost = '';
            try { playHost = new URL(fullVideoUrl).hostname; } catch (e) {}
            if (!fullVideoUrl || playHost.includes('music')) {
                return { success: true, isVideo: false, urls: [], videoUrl: null, audioUrl: result.data.music };
            }

            if (fullVideoUrl) { return { success: true, isVideo: true, url: fullVideoUrl }; }
        }
    } catch (e) { console.error('TikWM fetch failed:', e.message); }
    return { success: false, limited: false };
}

async function getAudio(url) {
    try {
        const response = await fetch(`https://tikwm.com/api/?url=${encodeURIComponent(url)}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(30000),
        });

        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch (jsonErr) { return { success: false }; }

        if (data.code === 0 && data.data && data.data.music) {
            const musicUrl = data.data.music.startsWith('http') ? data.data.music : `https://tikwm.com${data.data.music}`;
            return { success: true, url: musicUrl, title: data.data.music_info?.title || 'audio' };
        }
        // code -1 = limit harian gratis (10000 request/hari)
        if (data.code === -1) return { success: false, limited: true };
    } catch (e) {}
    return { success: false, limited: false };
}

// --- ENGINE 2: MULTI-DOWNLOADER 20+ SITUS (yt-dlp) ---
// Cobalt API (api.cobalt.tools/api/json) sudah mati — sekarang mengembalikan
// "Cannot POST /api/json", jadi semua download non-TikTok gagal. Diganti yt-dlp
// (sudah dites di VM ini: IG, YT jalan; pakai --no-check-certificate karena
// proxy sandbox mem-MITM TLS).
// yt-dlp kadang gagal sesaat (IG flaky / rate-limit sesaat) padahal link-nya
// valid — tanpa retry, satu kegagalan sesaat langsung jadi "Gagal memproses
// media" buat user. Coba sampai 2x dengan jeda 3 detik sebelum menyerah.
// (Kasus 2026-11-30 18:48 WIB: reel IG DfzKn9wogZw gagal padahal yt-dlp
// untuk link yang sama jalan normal beberapa menit kemudian.)
async function ytdlpGetUrl(url, attempts = 2) {
    for (let i = 0; i < attempts; i++) {
        const line = await new Promise((resolve) => {
            execFile(YTDLP, ['--no-check-certificate', '--no-playlist', '--no-warnings',
                ...jsRuntimeArgs, '-f', 'best[ext=mp4]/best', '--get-url', url],
                { timeout: 60000, maxBuffer: 1024 * 1024 },
                (err, stdout, stderr) => {
                    if (err) {
                        console.error('ytdlpGetUrl error:', url, String(stderr || err.message || '').trim().slice(0, 500));
                        return resolve(null);
                    }
                    const line = stdout.trim().split('\n').filter(Boolean)[0];
                    resolve(line || null);
                });
        });
        if (line) return line;
        if (i < attempts - 1) {
            console.log(`ytdlpGetUrl gagal, coba lagi (${i + 2}/${attempts}):`, url);
            await new Promise(r => setTimeout(r, 3000));
        }
    }
    console.error('ytdlpGetUrl gagal setelah', attempts, 'percobaan:', url);
    return null;
}

// Probe: ada format video-only (bv*) atau tidak. URL-nya dibuang —
// ini cuma penanda "ini video, bukan foto" buat kasus format gabungan
// tidak tersedia (YouTube Shorts). Lihat catatan di getMultiMedia.
function ytdlpHasVideoFormat(url) {
    return new Promise((resolve) => {
        execFile(YTDLP, ['--no-check-certificate', '--no-playlist', '--no-warnings',
            ...jsRuntimeArgs, '-f', 'bv*', '--get-url', url],
            { timeout: 60000, maxBuffer: 1024 * 1024 },
            (err, stdout, stderr) => {
                const ok = !err && !!stdout.trim();
                // Log alasan gagalnya — sebelumnya stderr dibuang, jadi
                // kegagalan probe di Altare 2026-12-23 tidak bisa
                // didiagnosis dari log sama sekali.
                if (!ok) console.error('ytdlpHasVideoFormat gagal:', url, String(stderr || (err && err.message) || '').trim().slice(0, 500));
                resolve(ok);
            });
    });
}

function ytdlpRunOnce(args, timeout) {
    return new Promise((resolve) => {
        execFile(YTDLP, args, { timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
            resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
        });
    });
}

// YouTube di Altare suksesnya acak (2026-12-25: client default
// kadang OK kadang format unavailable). Retry sampai 3x khusus
// error itu, jeda 2 detik.
async function ytdlpRun(args, timeout = 120000) {
    let r = await ytdlpRunOnce(args, timeout);
    const isYt = args.some(a => /youtube\.com|youtu\.be/.test(a));
    for (let i = 0; isYt && r.err && /Requested format is not available/.test(r.stderr) && i < 2; i++) {
        await new Promise(res => setTimeout(res, 2000));
        r = await ytdlpRunOnce(args, timeout);
    }
    return r;
}

// Audio yt-dlp: coba convert mp3 dulu (butuh ffmpeg — di Altare belum
// tentu ada, kasus mp3 YouTube gagal 2026-12-24 23:32 WIB). Kalau
// convert gagal, download format audio aslinya (m4a/webm) tanpa
// convert, tetap bisa diputar Discord. Stderr dicatat ke crash.log
// biar penyebabnya kelihatan, tidak senyap seperti sebelumnya.
async function ytdlpGetAudio(url, outPath) {
    const base = ['--no-check-certificate', '--no-playlist', '--no-warnings', ...jsRuntimeArgs];
    const mp3 = await ytdlpRun([...base, '-f', 'bestaudio', '-x', '--audio-format', 'mp3', '-o', outPath, url]);
    if (!mp3.err && fs.existsSync(outPath)) return { file: outPath, name: 'audio.mp3' };
    appendCrashLog('ytdlpAudioMp3Fail', (mp3.stderr || mp3.stdout).slice(-500));
    const outDir = path.dirname(outPath);
    const native = await ytdlpRun([...base, '-f', 'bestaudio[ext=m4a]/bestaudio', '-o', path.join(outDir, 'audio.%(ext)s'), url]);
    if (!native.err) {
        const found = fs.readdirSync(outDir).find((f) => f.startsWith('audio.') && !f.endsWith('.part'));
        if (found) return { file: path.join(outDir, found), name: found };
    }
    appendCrashLog('ytdlpAudioNativeFail', (native.stderr || native.stdout).slice(-500));
    return null;
}


// Pinterest ngeblok yt-dlp (403 JSON metadata) dan pin.it redirect ke
// halaman login. Jalur khusus: ambil pin id (dari URL /pin/<id> atau
// redirect pin.it), lalu tanya API widget publik Pinterest buat URL
// media aslinya (video tertinggi / embed original / gambar originals).
async function getPinterestMedia(url) {
    try {
        let pinId = (url.match(/\/pin\/(\d+)/) || [])[1];
        // pin.it redirect berantai (api.pinterest.com/url_shortener ->
        // halaman login berisi /pin/<id>), ikuti manual sampai ketemu.
        let hop = url;
        for (let i = 0; i < 5 && !pinId; i++) {
            const res = await fetch(hop, { redirect: 'manual', signal: AbortSignal.timeout(30000) });
            const loc = res.headers.get('location') || '';
            if (!loc) break;
            pinId = (decodeURIComponent(loc).match(/\/pin\/(\d+)/) || [])[1];
            hop = loc;
        }
        if (!pinId) return null;
        const api = `https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=${pinId}`;
        const res = await fetch(api, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) return null;
        const data = await res.json();
        const pin = data && data.data && data.data[0];
        if (!pin) return null;
        const vlist = pin.videos && pin.videos.video_list;
        if (vlist) {
            const vids = Object.values(vlist).filter(v => v && v.url);
            if (vids.length) {
                vids.sort((a, b) => (b.height || 0) - (a.height || 0));
                return vids[0].url;
            }
        }
        if (pin.embed && pin.embed.src) return pin.embed.src;
        if (pin.images) {
            const imgs = Object.values(pin.images).filter(i => i && i.url);
            if (imgs.length) {
                imgs.sort((a, b) => (b.width || 0) - (a.width || 0));
                return imgs[0].url.replace(/\/\d+x\//, '/originals/');
            }
        }
        return null;
    } catch (e) {
        console.error('getPinterestMedia gagal:', e.message);
        return null;
    }
}

async function getMultiMedia(url, isAudioOnly = false) {
    try {
        if (isAudioOnly) {
            const tmpDir = path.join(__dirname, `temp_audio_${Date.now()}`);
            fs.mkdirSync(tmpDir, { recursive: true });
            const outPath = path.join(tmpDir, 'audio.mp3');
            const audio = await ytdlpGetAudio(url, outPath);
            if (audio) return { success: true, file: audio.file, fileName: audio.name, tempDir: tmpDir };
            fs.rmSync(tmpDir, { recursive: true, force: true });
            return { success: false };
        }
        if (url.includes('pinterest.com') || url.includes('pin.it')) {
            const pinUrl = await getPinterestMedia(url);
            if (pinUrl) return { success: true, url: pinUrl };
        }
        const mediaUrl = await ytdlpGetUrl(url);
        if (mediaUrl) return { success: true, url: mediaUrl };
        // YouTube Shorts (kasus 2026-12-23, link YSrDDB6p860): format
        // gabungan video+audio (best) TIDAK tersedia, cuma format
        // video-only + audio-only terpisah, jadi --get-url best gagal
        // "Requested format is not available" dan hasil jatuh ke foto
        // thumbnail. Padahal sendOriginalVideo bisa download bv*+ba
        // lalu merge ffmpeg. Jadi kalau format video-only ada, anggap
        // sukses tanpa URL fallback — jalur merge yang kerja. Postingan
        // foto beneran tidak punya format video, probe ini gagal dan
        // fallback foto tetap jalan seperti sebelumnya.
        if (await ytdlpHasVideoFormat(url)) return { success: true, url: null };
    } catch (err) {
        console.error('yt-dlp error:', err.message);
    }
    return { success: false };
}

// --- ENGINE 2b: FOTO (postingan foto / carousel, mis. IG) ---
// yt-dlp gagal dengan "No video formats found!" kalau postingannya cuma
// foto — padahal foto-fotonya ada di `thumbnails` info dict. Pakai
// --ignore-no-formats-error -j supaya info dict tetap keluar, ambil
// thumbnail TERBESAR tiap item (thumbnails[0] itu yang PALING KECIL),
// download ke file lokal .jpg (URL CDN-nya berakhiran .heic tapi isinya
// JPEG — download lokal + nama .jpg supaya Discord kenali sebagai gambar).
// Kembalikan { success: true, files: [...], tempDir } atau { success: false }.
// Pilih thumbnail resolusi TERBESAR dari satu item. yt-dlp mengembalikan
// `thumbnails` urut dari kecil ke besar, jadi thumbnails[0] itu yang PALING
// KECIL (pernah bikin /picture burik). Kalau width/height ada, pilih yang
// luasnya paling besar; kalau tidak ada, utamakan URL bertanda resolusi asli
// (origin/maxres), kalau tidak ada juga ambil yang terakhir (paling besar
// menurut urutan yt-dlp).
function pickBestThumb(thumbs) {
    const withSize = thumbs.filter(t => t && t.url && Number(t.width) > 0 && Number(t.height) > 0);
    if (withSize.length > 0) {
        return withSize.reduce((a, b) =>
            (Number(a.width) * Number(a.height) >= Number(b.width) * Number(b.height)) ? a : b);
    }
    const origin = thumbs.find(t => t && t.url && /origin|maxres/i.test(t.url));
    if (origin) return origin;
    for (let i = thumbs.length - 1; i >= 0; i--) {
        if (thumbs[i] && thumbs[i].url) return thumbs[i];
    }
    return null;
}
async function ytdlpGetImages(url) {
    const tmpDir = path.join(__dirname, `temp_images_${Date.now()}`);
    try {
        // Retry 1x (jeda 3 detik) — kegagalan sesaat yt-dlp jangan langsung
        // jadi "Gagal memproses media". Lihat catatan di ytdlpGetUrl.
        let stdout = '';
        for (let i = 0; i < 2; i++) {
            stdout = await new Promise((resolve) => {
                execFile(YTDLP, ['--no-check-certificate', '--no-playlist', '--no-warnings',
                    ...jsRuntimeArgs, '--ignore-no-formats-error', '-j', '--skip-download', url],
                    { timeout: 60000, maxBuffer: 10 * 1024 * 1024 },
                    (err, out) => resolve(out || ''));
            });
            if (stdout.trim()) break;
            if (i === 0) {
                console.log('ytdlpGetImages gagal, coba lagi (2/2):', url);
                await new Promise(r => setTimeout(r, 3000));
            }
        }
        if (!stdout.trim()) console.error('ytdlpGetImages gagal setelah 2 percobaan:', url);
        const items = [];
        for (const line of stdout.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('{')) continue;
            try { items.push(JSON.parse(trimmed)); } catch (e) {}
        }
        // -j bisa keluar sebagai satu objek playlist berisi entries, atau
        // satu baris JSON per item carousel — tangani keduanya.
        const flat = [];
        for (const d of items) {
            if (Array.isArray(d.entries)) flat.push(...d.entries);
            else flat.push(d);
        }
        const imgUrls = [];
        const seenUrls = new Set();
        for (const item of flat) {
            const best = pickBestThumb(item.thumbnails || []);
            if (best && best.url && !seenUrls.has(best.url)) {
                seenUrls.add(best.url);
                imgUrls.push(best.url);
            }
            if (imgUrls.length >= 10) break;
        }
        if (imgUrls.length === 0) return { success: false };
        fs.mkdirSync(tmpDir, { recursive: true });
        const files = [];
        for (let i = 0; i < imgUrls.length; i++) {
            const filePath = path.join(tmpDir, `foto_${i + 1}.jpg`);
            try {
                const res = await fetch(imgUrls[i], {
                    headers: { 'User-Agent': 'Mozilla/5.0' },
                    signal: AbortSignal.timeout(30000),
                });
                if (!res.ok) continue;
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length < 1024) continue;
                fs.writeFileSync(filePath, buf);
                files.push(filePath);
            } catch (e) { console.error('download foto gagal:', e.message); }
        }
        if (files.length === 0) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            return { success: false };
        }
        return { success: true, files, tempDir: tmpDir };
    } catch (err) {
        console.error('ytdlpGetImages error:', err.message);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
        return { success: false };
    }
}

// Download video pada resolusi yang dipilih user (video+audio digabung
// ffmpeg jadi satu file mp4). Dipakai kalau user isi opsi `resolusi` di
// /use atau /usemp4 — format gabungan (mis. YT format 18) mentok di
// 360p/720p, jadi resolusi lebih tinggi harus download + gabung.
// `maxBytes` = batas ukuran hasil (default 25MB = batas attach Discord).
// Kembalikan { file, tempDir, size } kalau hasil <= maxBytes,
// { tooBig: true, size } kalau di atas batas, atau null kalau gagal.
async function ytdlpGetVideoMerged(url, height, maxBytes = MAX_ATTACH_BYTES) {
    const fmt = `bv*[height<=${height}]+ba/b[height<=${height}]`;
    const maxMB = Math.floor(maxBytes / 1048576);
    // 1) Cek ukuran dulu via -j (tanpa download) — jangan download video
    // panjang yang hasilnya pasti di atas batas.
    const estSize = await new Promise((resolve) => {
        execFile(YTDLP, ['--no-check-certificate', '--no-playlist', '--no-warnings', ...jsRuntimeArgs, '-f', fmt, '-S', 'res,fps,ext:mp4:m4a', '-j', '--skip-download', url], { timeout: 60000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => {
            if (err) return resolve(null);
            try {
                const d = JSON.parse(stdout);
                const formats = d.requested_formats || [d];
                const sum = formats.reduce((a, f) => a + (f.filesize || f.filesize_approx || 0), 0);
                resolve(sum > 0 ? sum : null);
            } catch (e) { resolve(null); }
        });
    });
    if (estSize !== null && estSize > maxBytes) return { tooBig: true, size: estSize };
    // 2) Download + gabung (dibatasi maxBytes — yt-dlp berhenti sendiri kalau
    // ternyata lebih besar, jadi tidak ada download raksasa).
    const tmpDir = path.join(__dirname, `temp_video_${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const outPath = path.join(tmpDir, 'video.mp4');
    const ok = await new Promise((resolve) => {
        execFile(YTDLP, ['--no-check-certificate', '--no-playlist', '--no-warnings', ...jsRuntimeArgs, '-f', fmt, '-S', 'res,fps,ext:mp4:m4a', '--merge-output-format', 'mp4', '--max-filesize', `${maxMB}M`, '-o', outPath, url], { timeout: maxBytes > MAX_ATTACH_BYTES ? 600000 : 300000 }, (err) => {
            resolve(!err && fs.existsSync(outPath));
        });
    });
    if (!ok) { fs.rmSync(tmpDir, { recursive: true, force: true }); return null; }
    const size = fs.statSync(outPath).size;
    if (size > maxBytes) { fs.rmSync(tmpDir, { recursive: true, force: true }); return { tooBig: true, size }; }
    return { file: outPath, tempDir: tmpDir, size };
}

// Download video resolusi asli ke file lokal via yt-dlp. Aturan user
// (2026-12-14): hasil video WAJIB resolusi asli di semua platform.
// URL CDN dari TikWM / --get-url sering cuma 540p (TikTok) atau format
// gabungan 360p (YouTube format 18), jadi jalur utama sekarang download
// lokal format TERBAIK yang tersedia: bv*+ba/b dengan sort res,fps
// (resolusi tertinggi dulu, mp4/m4a cuma tie-breaker — format lama
// bv*[ext=mp4] bisa mengunci ke resolusi lebih rendah). Juga dipakai
// sendVideo kalau URL CDN tidak layak di-attach ke Discord (403 /
// halaman error — kasus 425 byte 2026-12-13): yt-dlp bisa download
// file aslinya karena dia bawa header/cookie hasil ekstraksi, fetch
// polos (bot/Discord) tidak. Hasil diverifikasi ukuran + byte pertama
// supaya file error tidak pernah terkirim. Return { file, tempDir,
// size } atau null kalau gagal / hasil tidak masuk akal.
async function ytdlpDownloadLocal(url) {
    const tmpDir = path.join(__dirname, `temp_video_${Date.now()}`);
    try {
        fs.mkdirSync(tmpDir, { recursive: true });
        const outPath = path.join(tmpDir, 'video.mp4');
        const fmt = 'bv*+ba/b';
        const maxMB = Math.floor(HOST_MAX_BYTES / 1048576);
        // Retry 1x (jeda 3 detik): kegagalan yt-dlp sesaat jangan
        // langsung menjatuhkan hasil jadi embed+tombol (kasus berulang
        // 2026-12-14/15). Alasan gagal dicatat ke log biar penyebabnya
        // ketahuan, bukan ditebak.
        let okDl = false;
        for (let attempt = 1; attempt <= 2 && !okDl; attempt++) {
            okDl = await new Promise((resolve) => {
                execFile(YTDLP, ['--no-check-certificate', '--no-playlist', '--no-warnings', ...jsRuntimeArgs, '-f', fmt, '-S', 'res,fps,ext:mp4:m4a', '--merge-output-format', 'mp4', '--max-filesize', `${maxMB}M`, '-o', outPath, url], { timeout: 600000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
                    if (err) {
                        const tail = String(stderr || '').trim().split('\n').slice(-3).join(' | ');
                        console.error(`ytdlpDownloadLocal gagal (percobaan ${attempt}/2):`, url, '|', tail || err.message);
                    }
                    resolve(!err && fs.existsSync(outPath));
                });
            });
            if (!okDl && attempt === 1) await new Promise(r => setTimeout(r, 3000));
        }
        if (!okDl) { fs.rmSync(tmpDir, { recursive: true, force: true }); return null; }
        const size = fs.statSync(outPath).size;
        if (size < MIN_VIDEO_BYTES) { fs.rmSync(tmpDir, { recursive: true, force: true }); return null; }
        const fd = fs.openSync(outPath, 'r');
        const head = Buffer.alloc(64);
        fs.readSync(fd, head, 0, 64, 0);
        fs.closeSync(fd);
        if (head.toString('utf8').trimStart().startsWith('<')) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            return null;
        }
        return { file: outPath, tempDir: tmpDir, size };
    } catch (e) {
        console.error('ytdlpDownloadLocal error:', e.message);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (err) {}
        return null;
    }
}

// Batas file hosting (Gofile gratis ~10GB, tapi download+upload video
// raksasa lewat proxy lambat — batasi 512MB supaya tetap selesai).
const HOST_MAX_BYTES = 512 * 1024 * 1024;

// Upload file ke Gofile (gratis, tanpa API key). Return URL halaman
// download (https://gofile.io/d/xxxx), atau null kalau gagal.
// Dipakai kalau hasil merge resolusi pilihan user di atas batas Discord.
async function uploadToHost(filePath) {
    try {
        if (fs.statSync(filePath).size > HOST_MAX_BYTES) return null;
        const server = await new Promise((resolve) => {
            execFile('curl', ['-s', '--max-time', '30', 'https://api.gofile.io/servers'], (err, stdout) => {
                if (err) return resolve(null);
                try { resolve(JSON.parse(stdout).data.servers[0].name); } catch (e) { resolve(null); }
            });
        });
        if (!server) return null;
        const url = await new Promise((resolve) => {
            execFile('curl', ['-s', '--max-time', '600', '-F', `file=@${filePath}`, `https://${server}.gofile.io/uploadFile`], (err, stdout) => {
                if (err) return resolve(null);
                try {
                    const d = JSON.parse(stdout);
                    resolve(d.status === 'ok' && d.data && d.data.downloadPage ? d.data.downloadPage : null);
                } catch (e) { resolve(null); }
            });
        });
        return url;
    } catch (e) { return null; }
}

client.once('clientReady', async () => {
    console.log(`🤖 Bot Multi-Downloader Online: ${client.user.tag}`);
    // Penanda hidup gateway (2026-11-30): tulis timestamp + status ws tiap 10 detik
    // ke gateway-alive.json, supaya heartbeat-itz.sh bisa bedakan sesi gateway
    // yang masih hidup vs proses zombie yang sesinya sudah ditendang
    // (duplicate login tidak menulis baris log baru, jadi cek log saja buta).
    // Status 0 = READY (discord.js Status enum); sesi ditendang -> 5.
    const markGatewayAlive = () => {
        try { fs.writeFileSync(__dirname + '/gateway-alive.json', JSON.stringify({ ts: Date.now(), status: client.ws.status, ping: client.ws.ping })); } catch {}
    };
    // Catat boot + heartbeat terakhir proses sebelumnya ke crash.log
    // sebelum gateway-alive.json ditimpa, biar lama mati-nya kelihatan.
    try {
        const prev = JSON.parse(fs.readFileSync(__dirname + '/gateway-alive.json', 'utf8'));
        if (prev && prev.ts) appendCrashLog('boot', `prevHeartbeat=${new Date(prev.ts).toISOString()} gapSec=${Math.round((Date.now() - prev.ts) / 1000)} prevStatus=${prev.status}`);
        else appendCrashLog('boot', 'no prev heartbeat');
    } catch (e) { appendCrashLog('boot', 'no prev heartbeat'); }
    markGatewayAlive();
    setInterval(markGatewayAlive, 10000);
    client.user.setPresence({
        activities: [{ name: '/use & /help🌟', type: ActivityType.Custom }],
        status: 'online',
    });
    await registerCommands();
    // Link yang dikirim saat bot mati/restart tidak sampai ke messageCreate —
    // proses yang belum terjawab (2 jam terakhir) supaya tidak hilang.
    try { await catchUpMissedLinks(); } catch (e) { console.error('catch-up error:', e.message); }
    // Cek status limit TikWM saat startup — umumkan kalau lagi limit /
    // sudah pulih (probe 1 request, tidak membebani kuota).
    try { await probeTikwm(); } catch (e) {}
    // Probe YouTube sekali per boot (2026-12-25): kombinasi
    // client x cookies download bestaudio, tanpa retry.
    (async () => {
        await new Promise(r => setTimeout(r, 20000));
        const base = ['--js-runtimes', `node:${process.execPath}`,
            '--plugin-dirs', path.join(__dirname, 'plugins'),
            '--extractor-args', 'youtubepot-bgutilhttp:base_url=http://127.0.0.1:4416',
            '--remote-components', 'ejs:github'];
        for (const client of ['default', 'mweb']) {
            for (const cookies of [true, false]) {
                const out = path.join(__dirname, 'yt-probe-audio.%(ext)s');
                try {
                    const r = await ytdlpRunOnce(['--no-check-certificate', '--no-playlist',
                        ...base, '--extractor-args', `youtube:player_client=${client}`,
                        ...(cookies ? ['--cookies', path.join(__dirname, 'cookies.txt')] : []),
                        '-f', 'bestaudio/best', '-o', out,
                        'https://youtu.be/k1EsFvN6y4s'], 180000);
                    const f = fs.readdirSync(__dirname).find(n => n.startsWith('yt-probe-audio.'));
                    const size = f ? fs.statSync(path.join(__dirname, f)).size : 0;
                    appendCrashLog('ytComboProbe', `${client} cookies=${cookies ? 1 : 0} ${!r.err && size > 10000 ? 'OK' : 'FAIL'} size=${size}`);
                    if (f) fs.unlinkSync(path.join(__dirname, f));
                } catch (e) { appendCrashLog('ytComboProbe', `${client} cookies=${cookies ? 1 : 0} FAIL ${e.message}`); }
            }
        }
    })().catch(() => {});
});

// --- FITUR AUTO-DETECT LINK DARI CHAT ---
// Pesan user dihapus LANGSUNG begitu link terbaca (privasi — sebelum orang
// lain sempat lihat siapa yang kirim). Selama proses, bot cukup menampilkan
// indikator "typing" (seperti "thinking" di slash command), tanpa pesan
// loading publik yang nyangkut di channel.

// Hapus pesan link user, retry 3x (jeda 1 lalu 2 detik) kalau gagal.
// Cuma hapus pesan yang berisi link dari domain yang didukung — jangan
// pernah hapus pesan biasa. Return true kalau berhasil / sudah terhapus.
// JANGAN gate di message.deletable: flag itu dari cache permission dan
// bisa false sesaat padahal bot sebenarnya boleh hapus — dulu itu bikin
// hapus-awal ke-skip diam-diam (tanpa log), pesan baru kehapus di akhir
// setelah hasil terkirim (laporan Raden 2026-12-18). Coba hapus saja,
// error-nya yang dicatat. Cek SEMUA link di pesan, bukan cuma yang
// pertama (link pertama bisa bukan domain yang didukung).
async function tryDeleteMessage(message, label) {
    if (!message) return false;
    const urls = [...(message.content || '').matchAll(/(https?:\/\/[^\s]+)/g)].map((m) => m[1]);
    if (!urls.some((u) => supportedDomains.some((d) => u.includes(d)))) return false;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try { await message.delete(); return true; }
        catch (e) {
            // 10008 = Unknown Message: pesannya sudah terhapus (mis. dihapus
            // duluan oleh catch-up / percobaan sebelumnya) — bukan error.
            if (e.code === 10008) return true;
            console.error(`Gagal hapus pesan (${label}, percobaan ${attempt}):`, e.code || e.message);
            if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1000));
        }
    }
    return false;
}

// Bersihkan pesan error bot ("❌ Gagal memproses media") untuk link yang
// sama, supaya channel tidak dipenuhi error berulang. Dipanggil sebelum
// kirim error baru (biar cuma ada 1 error per link) dan sesudah sukses
// (error lama sudah tidak relevan lagi — link-nya akhirnya berhasil).
// Cocokkan berdasarkan URL tanpa query string, karena IG/TikTok mengubah
// param tracking (?gwpx=, ?cnvx=, ...) tiap kali link di-copy.
function normalizeUrlKey(u) {
    try {
        const parsed = new URL(u);
        return `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`;
    } catch (e) { return u.split('?')[0].split('#')[0].replace(/\/$/, ''); }
}
async function cleanupOldErrorMessages(channel, targetUrl) {
    if (!channel || !channel.messages || typeof channel.messages.fetch !== 'function') return;
    const key = normalizeUrlKey(targetUrl);
    let messages;
    try { messages = await channel.messages.fetch({ limit: 50 }); } catch (e) { return; }
    for (const msg of messages.values()) {
        if (!msg.author || msg.author.id !== client.user.id) continue;
        if (!msg.content || !msg.content.startsWith('❌ Gagal memproses media')) continue;
        const m = msg.content.match(/(https?:\/\/[^\s<>]+)/);
        if (!m || normalizeUrlKey(m[1]) !== key) continue;
        try { await msg.delete(); } catch (e) {}
    }
}

async function handleMediaMessage(message) {
    if (message.author.bot) return false;
    // Satu pesan bisa berisi beberapa link (mis. 2 link TikTok sekaligus) —
    // proses semuanya satu per satu, bukan cuma link pertama.
    const targetUrls = [...new Set(
        [...(message.content || '').matchAll(/(https?:\/\/[^\s]+)/g)].map((m) => m[1])
    )].filter((u) => supportedDomains.some((domain) => u.includes(domain)));
    if (!targetUrls.length) return false;
    if (handledMessageIds.has(message.id)) return false;
    handledMessageIds.add(message.id);
    // Catat pengirim ke file lokal saja (bukan bot.log / channel):
    // pesan link auto-dihapus, jadi tanpa ini pengirim tidak bisa
    // dicek lagi sesudahnya (kasus 2026-12-19, Raden nanya siapa
    // yang ngirim link dan log tidak punya jawabannya).
    try {
        fs.appendFileSync(path.join(__dirname, 'sender-log.jsonl'), JSON.stringify({
            ts: new Date().toISOString(), via: 'message',
            authorId: message.author.id, author: message.author.tag,
            channelId: message.channel.id, urls: targetUrls,
        }) + '\n');
    } catch (e) {}

    // Di server asdaw, bot hanya merespon link di #bot-downloader.
    // Link di channel asdaw lain: hapus pesannya, jangan diproses.
    if (message.guild && message.guild.id === '1382229810335453206' && message.channel.id !== '1578454912453574828') {
        await tryDeleteMessage(message, 'bukan-bot-downloader');
        return false;
    }

    // Auto-delete DIBALIKKAN 2026-11-29 (atas permintaan user), dioptimasi:
    // hapus LANGSUNG begitu link terbaca, lalu coba lagi di akhir proses
    // kalau masih ada (mis. hapus pertama gagal / bot sempat error).
    let deleted = await tryDeleteMessage(message, 'awal');
    const tagIds = [...message.mentions.users.keys()].filter((id) => id !== client.user.id);
    const sendTagged = (msg) => message.channel.send(tagIds.length && typeof msg === 'object'
        ? { ...msg, content: [tagIds.map((id) => `<@${id}>`).join(' '), msg.content].filter(Boolean).join('\n'), allowedMentions: { users: tagIds } }
        : msg);
    // Shortcut tanpa slash (request ir 2026-12-24): ketik "mp3 <link>"
    // hasilnya mp3, "picture/foto <link>" hasilnya foto, "mp4 <link>"
    // video seperti biasa. Buat yang malas ngetik perintah slash.
    const shortcutMatch = (message.content || '').trim().match(/^\.?(mp3|mp4|picture|pic|foto)\b/i);
    const shortcutMode = !shortcutMatch ? null
        : shortcutMatch[1].toLowerCase() === 'mp3' ? 'mp3'
        : shortcutMatch[1].toLowerCase() === 'mp4' ? null
        : 'picture';
    let anySent = false;
    for (let i = 0; i < targetUrls.length; i++) {
    const targetUrl = targetUrls[i];
    const captionText = shortOriginalLink(targetUrl);
    // Tiap link: pulsa "typing" sekali di awal prosesnya (timer interval
    // di atas bisa sudah berhenti setelah link sebelumnya selesai).
    message.channel.sendTyping().catch(() => {});
    // Indikator "typing" (seperti "thinking" di slash command) — bukan
    // pesan loading publik. Typing Discord cuma tahan ~10 detik, jadi
    // diulang tiap 8 detik sampai proses selesai.
    const typingTimer = setInterval(() => { message.channel.sendTyping().catch(() => {}); }, 8000);
    message.channel.sendTyping().catch(() => {});
    const stopTyping = () => clearInterval(typingTimer);
    const isTikTok = targetUrl.includes('tiktok.com');
    let sent = false;

    // SHORTCUT "mp3 <link>" — sama seperti /usemp3.
    if (shortcutMode === 'mp3') {
        let result = isTikTok ? await getAudio(targetUrl) : await getMultiMedia(targetUrl, true);
        const tikwmAudioLimited = isTikTok && !!result.limited;
        if (!result.success && isTikTok) {
            console.log('TikWM audio gagal, fallback ke yt-dlp untuk:', targetUrl);
            result = await getMultiMedia(targetUrl, true);
        }
        if (result.success) {
            if (tikwmState.limited) await announceTikwmRecovered(message.channel);
            const dlUrl = result.url || targetUrl;
            const row = safeLinkRow('View / Download MP3', dlUrl, targetUrl);
            try {
                const attachment = result.file
                    ? new AttachmentBuilder(result.file, { name: result.fileName || 'audio.mp3' })
                    : new AttachmentBuilder(result.url, { name: `${isTikTok ? (result.title || 'audio') : 'audio'}.mp3` });
                await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: [attachment], components: row ? [row] : [] });
                sent = true;
            } catch (err) {
                await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], components: row ? [row] : [] });
                sent = true;
            }
            if (result.tempDir) fs.rmSync(result.tempDir, { recursive: true, force: true });
        } else if (tikwmAudioLimited) {
            queueTikwmLink({ url: targetUrl, channelId: message.channel.id, userId: message.author.id, kind: 'usemp3' });
            const justAnnounced = await announceTikwmLimit(message.channel);
            if (!justAnnounced) await sendTagged({ content: `⏳ Your link has been queued and will be processed automatically once TikTok is back.\n${captionText}` });
        } else {
            await sendTagged({ content: `❌ Failed to process media. Server unavailable or invalid link.\n${captionText}` });
        }
        stopTyping();
    }

    // SHORTCUT "picture/foto <link>" — sama seperti /picture.
    else if (shortcutMode === 'picture') {
        if (isTikTok) {
            const result = await getTikTok(targetUrl);
            if (result.success) {
                if (tikwmState.limited) await announceTikwmRecovered(message.channel);
                if (!result.isVideo && result.urls.length > 0) {
                    const attachments = result.urls.slice(0, 10).map((url, i) => new AttachmentBuilder(url, { name: `foto_${i + 1}.jpg` }));
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                    sent = true;
                } else if (result.isVideo) {
                    await sendTagged({ content: `❌ This looks like a video — just paste the link to download it.\n${captionText}` });
                } else {
                    await sendTagged({ content: `❌ Could not retrieve the photos from this post. Please try again later.\n${captionText}` });
                }
            } else {
                console.log('TikWM gagal, fallback ke yt-dlp foto untuk:', targetUrl);
                const fb = await ytdlpGetImages(targetUrl);
                if (fb.success) {
                    const attachments = fb.files.map((file, i) => new AttachmentBuilder(file, { name: `foto_${i + 1}.jpg` }));
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                    fs.rmSync(fb.tempDir, { recursive: true, force: true });
                    sent = true;
                } else if (result.limited) {
                    queueTikwmLink({ url: targetUrl, channelId: message.channel.id, userId: message.author.id, kind: 'picture' });
                    const justAnnounced = await announceTikwmLimit(message.channel);
                    if (!justAnnounced) await sendTagged({ content: `⏳ Your link has been queued and will be processed automatically once TikTok is back.\n${captionText}` });
                } else {
                    await sendTagged({ content: `❌ Failed to process media. Server unavailable or invalid link.\n${captionText}` });
                }
            }
        } else {
            const result = await ytdlpGetImages(targetUrl);
            if (result.success) {
                const attachments = result.files.map((file, i) => new AttachmentBuilder(file, { name: `foto_${i + 1}.jpg` }));
                await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                fs.rmSync(result.tempDir, { recursive: true, force: true });
                sent = true;
            } else {
                await sendTagged({ content: `❌ Failed to process media. Server unavailable or invalid link.\n${captionText}` });
            }
        }
        stopTyping();
    }

    // JIKA LINK TIKTOK -> Eksekusi pakai Engine 1 (TikWM)
    else if (isTikTok) {
        const result = await getTikTok(targetUrl);
        if (result.success) {
            // TikWM berhasil lagi setelah sempat limit — beri tahu user.
            if (tikwmState.limited) await announceTikwmRecovered(message.channel);
            if (!result.isVideo) {
                if (result.urls.length === 1) {
                    try {
                        const renderData = await renderSingleTikTokSlide(result.urls[0], result.audioUrl, `${message.id}-${i}`);
                        const attachment = new AttachmentBuilder(renderData.outputPath, { name: 'slide_video.mp4' });
                        await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: [attachment] });
                        stopTyping();
                        fs.rmSync(renderData.tempDir, { recursive: true, force: true });
                        sent = true;
                    } catch (renderErr) {
                        stopTyping();
                        await sendTagged({ content: `❌ Failed to render photos into a video.\n${captionText}` });
                    }
                } else if (result.urls.length > 1) {
                    const attachments = result.urls.slice(0, 10).map((url, i) =>
                        new AttachmentBuilder(url, { name: `foto_${i + 1}.jpg` })
                    );
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                    stopTyping();
                    sent = true;
                } else {
                    // Postingan foto tapi TikWM tidak mengembalikan gambarnya
                    // — jangan kirim file palsu, beri tahu user saja.
                    stopTyping();
                    await sendTagged({ content: `❌ Couldn't retrieve the photos from this post. Please try again later.\n${captionText}` });
                }
            } else {
                sent = await sendOriginalVideo({
                    captionText,
                    sourceUrl: targetUrl,
                    fallbackUrl: result.url,
                    send: (msg) => sendTagged(msg),
                    cleanup: stopTyping,
                });
            }
        } else {
            // TikWM gagal (sering kena limit 10000/hari) — fallback ke yt-dlp (Engine 2)
            console.log('TikWM gagal, fallback ke yt-dlp untuk:', targetUrl);
            const fb = await getMultiMedia(targetUrl, false);
            if (fb.success) {
                sent = await sendOriginalVideo({
                    captionText,
                    sourceUrl: targetUrl,
                    fallbackUrl: fb.url,
                    send: (msg) => sendTagged(msg),
                    cleanup: stopTyping,
                    strict: true,
                });
            } else {
                stopTyping();
                await cleanupOldErrorMessages(message.channel, targetUrl);
                if (result.limited) {
                    // Kena limit harian: simpan link ke antrian (diproses
                    // otomatis begitu TikTok bisa lagi) + umumkan sekali
                    // saja lewat pengumuman channel. Kalau pengumuman
                    // baru saja dikirim, jangan kirim balasan per-link
                    // lagi (biar tidak double) — pengumumannya sudah
                    // menjelaskan link akan diantrikan.
                    queueTikwmLink({ url: targetUrl, channelId: message.channel.id, userId: message.author.id, kind: 'auto' });
                    const justAnnounced = await announceTikwmLimit(message.channel);
                    if (!justAnnounced) {
                        await sendTagged({ content: `⏳ Your link has been queued and will be processed automatically once TikTok is back.\n${captionText}` });
                    }
                } else {
                    await sendTagged({ content: `❌ Failed to process media. Server unavailable or invalid link.\n${captionText}` });
                }
            }
        }
    }

    // JIKA BUKAN TIKTOK (IG, YT, TWITTER, DLL) -> Engine 2 (yt-dlp).
    // Aturan sama seperti TikTok: resolusi asli, <= 25MB kirim file
    // langsung ke pesan, > 25MB kirim tombol link buat download web.
    else {
        const result = await getMultiMedia(targetUrl, false);
        if (result.success) {
            sent = await sendOriginalVideo({
                captionText,
                sourceUrl: targetUrl,
                fallbackUrl: result.url,
                send: (msg) => sendTagged(msg),
                cleanup: stopTyping,
            });
        }
        if (!sent) {
            // Bukan video (mis. postingan foto / carousel IG) — coba kirim fotonya.
            const imgs = /youtube\.com|youtu\.be/.test(targetUrl)
                ? { success: false } // YouTube tidak punya postingan foto; thumbnail bukan hasil (2026-12-24)
                : await ytdlpGetImages(targetUrl);
            if (imgs.success) {
                const attachments = imgs.files.map((f, i) =>
                    new AttachmentBuilder(f, { name: `foto_${i + 1}.jpg` })
                );
                await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                stopTyping();
                fs.rmSync(imgs.tempDir, { recursive: true, force: true });
                sent = true;
            } else {
                stopTyping();
                await cleanupOldErrorMessages(message.channel, targetUrl);
                await sendTagged({ content: `❌ Failed to process media. Server unavailable or invalid link.\n${captionText}` });
            }
        }
    }

    // Kalau link ini akhirnya berhasil, hapus pesan error lama untuk link
    // yang sama — sudah tidak relevan lagi dan cuma mengotori channel.
    if (sent) await cleanupOldErrorMessages(message.channel, targetUrl).catch(() => {});
    if (sent) anySent = true;
    } // akhir for (targetUrl of targetUrls)

    // Pengaman: coba hapus lagi pesan user kalau hapus di awal gagal.
    // (Jangan panggil stopTyping() di sini — stopTyping dideklarasi di
    // dalam loop per-link, jadi panggilan di luar loop melempar
    // ReferenceError di setiap pesan yang diproses.)
    if (!deleted) await tryDeleteMessage(message, 'akhir');
    return anySent;
}

client.on('messageCreate', (message) => {
    handleMediaMessage(message).catch((e) => {
        console.error('handleMediaMessage error:', e.message);
        // Kalau prosesnya error di tengah jalan, tetap coba hapus pesannya
        // — jangan sampai link ketinggalan gara-gara error. (Hanya di jalur
        // error: jalur sukses sudah dihapus di awal + akhir proses, jadi
        // jangan coba hapus lagi di sini — pesannya sudah tidak ada dan
        // cuma menghasilkan error 10008 di log.)
        tryDeleteMessage(message, 'post-error').catch(() => {});
    });
});

// Link yang terlewat saat bot mati/restart: proses yang belum terjawab
// (2 jam terakhir, 20 pesan per channel) supaya tidak hilang begitu saja.
// Juga hapus pesan link yang sudah terjawab tapi pesannya masih ada —
// itu penyebab "bot balik online tapi pesannya nggak kehapus".
let catchUpRunning = false;
async function catchUpMissedLinks() {
    if (catchUpRunning) return;
    catchUpRunning = true;
    try {
        const cutoff = Date.now() - 120 * 60 * 1000;
        for (const guild of client.guilds.cache.values()) {
            const channels = guild.channels.cache.filter((c) => c.isTextBased() && c.viewable);
            for (const channel of channels.values()) {
                let messages;
                try { messages = await channel.messages.fetch({ limit: 20 }); } catch (e) { continue; }
                const sorted = [...messages.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
                for (const msg of sorted) {
                    if (msg.author.bot || msg.createdTimestamp < cutoff) continue;
                    if (handledMessageIds.has(msg.id)) continue;
                    const match = msg.content.match(/(https?:\/\/[^\s]+)/);
                    if (!match) continue;
                    const targetUrl = match[1];
                    if (!supportedDomains.some((d) => targetUrl.includes(d))) continue;
                    // Jawaban bot berupa embed (URL ada di deskripsi embed,
                    // bukan di content pesan) — cek keduanya supaya pesan
                    // yang sudah terjawab tidak diproses ulang jadi dobel.
                    const answered = sorted.some((m) => m.author.id === client.user.id && m.createdTimestamp > msg.createdTimestamp && (m.content.includes(targetUrl) || m.content.includes(canonicalMediaUrl(targetUrl)) || (m.embeds || []).some((e) => (e.description || '').includes(targetUrl) || (e.description || '').includes(canonicalMediaUrl(targetUrl)))));
                    if (answered) {
                        // Sudah dijawab bot tapi pesan aslinya masih ada —
                        // hapus saja, jangan diproses ulang.
                        await tryDeleteMessage(msg, 'catch-up-terjawab');
                        continue;
                    }
                    try { await handleMediaMessage(msg); } catch (e) { console.error('catch-up error:', e.message); }
                }
            }
        }
    } finally {
        catchUpRunning = false;
    }
}

// Sweep berkala: bersihkan pesan link yang ketinggalan, mis. bot sempat
// error / reconnect tanpa restart penuh (clientReady tidak jalan lagi).
setInterval(() => {
    catchUpMissedLinks().catch((e) => console.error('sweep error:', e.message));
    // Cek berkala apakah limit TikWM sudah reset — umumkan kalau pulih.
    probeTikwm().catch(() => {});
}, 10 * 60 * 1000);


// --- FITUR SLASH COMMANDS ---
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const { commandName } = interaction;

    // HANDLER /help — panduan cara pakai (tanpa link, jadi ditangani
    // sebelum validasi link di bawah). Dikirim ephemeral (cuma yang
    // manggil yang lihat) supaya tidak spam channel.
    if (commandName === 'help') {
        const helpEmbed = {
            title: 'AetherDL — Panduan',
            description: 'Bot download video dari TikTok, Instagram, YouTube, X, Facebook, Reddit, dan Pinterest.',
            color: 0x5865F2,
            fields: [
                {
                    name: 'Cara pakai',
                    value: '**1. Paste link langsung di chat** — bot otomatis proses. Pesan link kamu langsung dihapus begitu dibaca (privasi, biar tidak kelihatan siapa yang minta).\n**Shortcut:** ketik `mp3 <link>` buat audio, `foto <link>` buat foto, `mp4 <link>` buat video.\n**2. Pakai slash command:** `/use <link>`, `/usemp4 <link>`, `/usemp3 <link>`, atau `/picture <link>`.',
                },
                {
                    name: 'Perintah',
                    value: '`/use <link>` — Download video (bisa pilih resolusi)\n`/usemp4 <link>` — Download video sebagai MP4 (bisa pilih resolusi)\n`/usemp3 <link>` — Download audio sebagai MP3\n`/picture <link>` — Download pictures as images\n`/help` — Panduan ini',
                },
                {
                    name: 'Resolusi',
                    value: '`/use` dan `/usemp4` punya opsi `resolusi` (144p / 240p / 360p / 480p / 720p / 1080p / 1440p / 2160p). Kosongkan = otomatis (resolusi asli).',
                },
                {
                    name: 'Aturan file',
                    value: 'Video ≤ 25MB dikirim sebagai file (bisa di-play langsung di Discord). Di atas 25MB dikirim tombol link download. Hasil HD di atas 25MB di-upload ke file hosting dan dikirim link HD-nya.',
                },
                {
                    name: 'Platform',
                    value: 'TikTok • Instagram • YouTube • X • Facebook • Reddit • Pinterest',
                },
            ],
        };
        return interaction.reply({ embeds: [helpEmbed], flags: MessageFlags.Ephemeral });
    }

    const rawLink = interaction.options.getString('link') || '';
    const tagIds = [...new Set([...rawLink.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]))];
    const targetUrl = (rawLink.match(/(https?:\/\/[^\s<>]+)/) || [])[1] || rawLink.trim();
    const captionText = shortOriginalLink(targetUrl);
    try {
        fs.appendFileSync(path.join(__dirname, 'sender-log.jsonl'), JSON.stringify({
            ts: new Date().toISOString(), via: commandName,
            authorId: interaction.user.id, author: interaction.user.tag,
            channelId: interaction.channelId, urls: [targetUrl],
        }) + '\n');
    } catch (e) {}
    const sendTagged = (msg) => interaction.channel.send(tagIds.length
        ? { ...msg, content: tagIds.map((id) => `<@${id}>`).join(' '), allowedMentions: { users: tagIds } }
        : msg);

    // Hilangkan batasan TikTok only agar user bisa naruh link IG, YT, X
    const isSupported = supportedDomains.some(domain => targetUrl.includes(domain));

    if (!isSupported) {
        return interaction.reply({ content: '❌ Please enter a valid media link (TikTok, IG, YT, X, FB, Reddit, Pinterest).', flags: MessageFlags.Ephemeral });
    }

    // Di server asdaw, slash command hanya di #bot-downloader.
    if (interaction.guild && interaction.guild.id === '1382229810335453206' && interaction.channel.id !== '1578454912453574828') {
        return interaction.reply({ content: '❌ Please use <#1578454912453574828> for downloads.', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const isTikTok = targetUrl.includes('tiktok.com');

    // HANDLER /usemp3
    if (commandName === 'usemp3') {
        let result = isTikTok ? await getAudio(targetUrl) : await getMultiMedia(targetUrl, true);
        // Simpan status limit TikWM sebelum fallback menimpa `result`.
        const tikwmAudioLimited = isTikTok && !!result.limited;
        // TikWM gagal — fallback ke yt-dlp untuk audio TikTok
        if (!result.success && isTikTok) {
            console.log('TikWM audio gagal, fallback ke yt-dlp untuk:', targetUrl);
            result = await getMultiMedia(targetUrl, true);
        }

        if (result.success) {
            const dlUrl = result.url || targetUrl;
            const row = safeLinkRow('View / Download MP3', dlUrl, targetUrl);

            try {
                if (result.file) {
                    // Audio dari yt-dlp: file mp3 lokal, hapus folder temp sesudah kirim
                    const attachment = new AttachmentBuilder(result.file, { name: result.fileName || 'audio.mp3' });
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: [attachment], components: row ? [row] : [] });
                    await interaction.deleteReply();
                    if (result.tempDir) fs.rmSync(result.tempDir, { recursive: true, force: true });
                } else {
                    const attachment = new AttachmentBuilder(result.url, { name: `${isTikTok ? (result.title || 'audio') : 'audio'}.mp3` });
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: [attachment], components: row ? [row] : [] });
                    await interaction.deleteReply();
                }
            } catch (err) {
                await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)] });
                await interaction.deleteReply();
                if (result.tempDir) fs.rmSync(result.tempDir, { recursive: true, force: true });
            }
        } else if (tikwmAudioLimited) {
            queueTikwmLink({ url: targetUrl, channelId: interaction.channel.id, userId: interaction.user.id, kind: 'usemp3' });
            await announceTikwmLimit(interaction.channel);
            await interaction.editReply({ content: '⏳ Your link has been queued and will be processed automatically once TikTok is back.' });
        } else {
            await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
        }
        return;
    }

    // HANDLER /picture — kirim foto mentah sebagai attachment (tanpa
    // digabung jadi video seperti /use). TikTok slide -> foto-foto dari
    // TikWM; non-TikTok -> ytdlpGetImages (Engine 2b).
    if (commandName === 'picture') {
        if (isTikTok) {
            const result = await getTikTok(targetUrl);
            if (result.success) {
                // TikWM berhasil lagi setelah sempat limit — beri tahu user.
                if (tikwmState.limited) await announceTikwmRecovered(interaction.channel);
                if (!result.isVideo) {
                    if (result.urls.length > 0) {
                        const attachments = result.urls.slice(0, 10).map((url, i) =>
                            new AttachmentBuilder(url, { name: `foto_${i + 1}.jpg` })
                        );
                        await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                        await interaction.deleteReply();
                    } else {
                        await interaction.editReply({ content: '❌ Could not retrieve the photos from this post. Please try again later.' });
                    }
                } else {
                    await interaction.editReply({ content: '❌ This looks like a video — use /use to download it.' });
                }
            } else {
                // TikWM gagal — fallback ke yt-dlp foto (Engine 2b).
                console.log('TikWM gagal, fallback ke yt-dlp foto untuk:', targetUrl);
                const fb = await ytdlpGetImages(targetUrl);
                if (fb.success) {
                    const attachments = fb.files.map((file, i) => new AttachmentBuilder(file, { name: `foto_${i + 1}.jpg` }));
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                    await interaction.deleteReply();
                    fs.rmSync(fb.tempDir, { recursive: true, force: true });
                } else if (result.limited) {
                    queueTikwmLink({ url: targetUrl, channelId: interaction.channel.id, userId: interaction.user.id, kind: 'picture' });
                    await announceTikwmLimit(interaction.channel);
                    await interaction.editReply({ content: '⏳ Your link has been queued and will be processed automatically once TikTok is back.' });
                } else {
                    await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
                }
            }
        } else {
            const result = await ytdlpGetImages(targetUrl);
            if (result.success) {
                const attachments = result.files.map((file, i) => new AttachmentBuilder(file, { name: `foto_${i + 1}.jpg` }));
                await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                await interaction.deleteReply();
                fs.rmSync(result.tempDir, { recursive: true, force: true });
            } else {
                await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
            }
        }
        return;
    }

    // HANDLER /use DAN /usemp4
    if (commandName === 'use' || commandName === 'usemp4') {
        if (isTikTok) {
            const result = await getTikTok(targetUrl);
            if (result.success) {
                // TikWM berhasil lagi setelah sempat limit — beri tahu user.
                if (tikwmState.limited) await announceTikwmRecovered(interaction.channel);
                if (!result.isVideo) {
                    if (result.urls.length === 1) {
                        await interaction.editReply({ content: '⏳ Merging photos & audio...' });
                        try {
                            const renderData = await renderSingleTikTokSlide(result.urls[0], result.audioUrl, interaction.id);
                            const attachment = new AttachmentBuilder(renderData.outputPath, { name: 'slide_video.mp4' });

                            await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: [attachment] });
                            await interaction.deleteReply(); 
                            fs.rmSync(renderData.tempDir, { recursive: true, force: true });
                        } catch (renderErr) {
                            await interaction.editReply({ content: '❌ Failed to render photos into a video.' });
                        }
                    } else if (result.urls.length > 1) {
                        const attachments = result.urls.slice(0, 10).map((url, i) => 
                            new AttachmentBuilder(url, { name: `foto_${i + 1}.jpg` })
                        );
                        await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                        await interaction.deleteReply();
                    } else {
                        // Postingan foto tapi TikWM tidak mengembalikan gambarnya.
                        await interaction.editReply({ content: '❌ Could not retrieve the photos from this post. Please try again later.' });
                    }
                } else {
                    await sendOriginalVideo({
                        captionText,
                        sourceUrl: targetUrl,
                        fallbackUrl: result.url,
                        send: (msg) => sendTagged(msg),
                        cleanup: () => interaction.deleteReply(),
                    });
                }
            } else {
                // TikWM gagal (sering kena limit 10000/hari) — fallback ke yt-dlp (Engine 2)
                console.log('TikWM gagal, fallback ke yt-dlp untuk:', targetUrl);
                const fb = await getMultiMedia(targetUrl, false);
                if (fb.success) {
                    await sendOriginalVideo({
                        captionText,
                        sourceUrl: targetUrl,
                        fallbackUrl: fb.url,
                        send: (msg) => sendTagged(msg),
                        cleanup: () => interaction.deleteReply(),
                        strict: true,
                    });
                } else if (result.limited) {
                    queueTikwmLink({ url: targetUrl, channelId: interaction.channel.id, userId: interaction.user.id, kind: commandName });
                    await announceTikwmLimit(interaction.channel);
                    await interaction.editReply({ content: '⏳ Your link has been queued and will be processed automatically once TikTok is back.' });
                } else {
                    await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
                }
            }
        } else {
            // EKSEKUSI MULTI-MEDIA (IG, YT, DLL) — aturan sama seperti TikTok.
            // Kalau user isi opsi `resolusi`, download + gabung di resolusi
            // itu (TikTok tidak kena opsi ini — videonya sudah resolusi asli).
            const resolusi = interaction.options.getString('resolusi');
            if (resolusi) {
                const height = parseInt(resolusi, 10);
                const merged = await ytdlpGetVideoMerged(targetUrl, height);
                if (merged && merged.file) {
                    const row = safeLinkRow('View / Download Link', targetUrl);
                    const attachment = new AttachmentBuilder(merged.file, { name: 'video.mp4' });
                    await sendTagged({ embeds: [platformEmbed(targetUrl, `${captionText}\n📹 Resolusi ${resolusi}p`)], files: [attachment], components: row ? [row] : [] });
                    await interaction.deleteReply();
                    fs.rmSync(merged.tempDir, { recursive: true, force: true });
                } else {
                    // Terlalu besar buat Discord (>25MB) atau ukuran tidak
                    // diketahui — download + gabung, upload ke file hosting
                    // (Gofile), kirim link HD sebagai pesan baru.
                    try { await interaction.editReply({ content: `⏳ Download ${resolusi}p & upload ke file hosting...` }); } catch (e) {}
                    const hosted = await ytdlpGetVideoMerged(targetUrl, height, HOST_MAX_BYTES);
                    let hostUrl = null;
                    if (hosted && hosted.file) {
                        hostUrl = await uploadToHost(hosted.file);
                        fs.rmSync(hosted.tempDir, { recursive: true, force: true });
                    }
                    if (hostUrl) {
                        const row = safeLinkRow('View / Download Link', hostUrl, targetUrl);
                        const sizeMB = (hosted.size / 1048576).toFixed(0);
                        await sendTagged({ embeds: [platformEmbed(targetUrl, `${captionText}\n📹 Resolusi ${resolusi}p • ${sizeMB}MB\n⬇️ Download HD: ${hostUrl}`)], components: row ? [row] : [] });
                        try { await interaction.deleteReply(); } catch (e) {}
                    } else {
                        // Upload gagal / hasil di atas batas host — fallback ke link biasa.
                        const result = await getMultiMedia(targetUrl, false);
                        if (result.success && !result.url) {
                            // Video tanpa format gabungan (mis. Shorts):
                            // tidak ada URL fallback, langsung jalur merge.
                            const okMerge = await sendOriginalVideo({
                                captionText,
                                sourceUrl: targetUrl,
                                send: (msg) => sendTagged(msg),
                                cleanup: () => interaction.deleteReply(),
                                fallbackUrl: null,
                            });
                            if (!okMerge) {
                                try { await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' }); } catch (e) {}
                            }
                        } else if (result.success) {
                            const fbRes = await sendVideo({
                                captionText,
                                videoUrl: result.url,
                                sourceUrl: targetUrl,
                                send: (msg) => sendTagged(msg),
                                cleanup: () => interaction.deleteReply(),
                            });
                            if (fbRes && fbRes.degraded) {
                                // Kirim ulang yang benar, hapus pesan errornya.
                                await new Promise(r => setTimeout(r, 5000));
                                const retryRes = await sendOriginalVideo({
                                    captionText,
                                    sourceUrl: targetUrl,
                                    send: (msg) => sendTagged(msg),
                                    cleanup: () => interaction.deleteReply(),
                                    fallbackUrl: result.url,
                                });
                                if (retryRes && fbRes.message) { try { await fbRes.message.delete(); } catch (e) {} }
                            }
                        } else {
                            await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
                        }
                    }
                }
                return;
            }
            const result = await getMultiMedia(targetUrl, false);
            let sentVideo = false;
            if (result.success) {
                sentVideo = await sendOriginalVideo({
                    captionText,
                    sourceUrl: targetUrl,
                    fallbackUrl: result.url,
                    send: (msg) => sendTagged(msg),
                    cleanup: () => interaction.deleteReply(),
                });
            }
            if (!sentVideo) {
                // Bukan video (mis. postingan foto / carousel IG) — coba kirim fotonya.
                const imgs = /youtube\.com|youtu\.be/.test(targetUrl)
                ? { success: false } // YouTube tidak punya postingan foto; thumbnail bukan hasil (2026-12-24)
                : await ytdlpGetImages(targetUrl);
                if (imgs.success) {
                    const attachments = imgs.files.map((f, i) =>
                        new AttachmentBuilder(f, { name: `foto_${i + 1}.jpg` })
                    );
                    await sendTagged({ embeds: [platformEmbed(targetUrl, captionText)], files: attachments });
                    try { await interaction.deleteReply(); } catch (e) {}
                    fs.rmSync(imgs.tempDir, { recursive: true, force: true });
                } else {
                    try {
                        await interaction.editReply({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
                    } catch (e) {
                        await sendTagged({ content: '❌ Failed to process media. Server unavailable or invalid link.' });
                    }
                }
            }
        }
    }
});

client.login(BOT_TOKEN);