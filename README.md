<div align="center">

<img src="aetherdl-banner.gif" width="100%" alt="AetherDL banner" />

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&weight=600&size=19&pause=900&color=9B8CFF&center=true&vCenter=true&width=640&lines=Paste+a+link%2C+get+the+video;TikTok+%C2%B7+Instagram+%C2%B7+YouTube+%C2%B7+X;Original+resolution%2C+zero+fuss;Clean+channel%2C+tidy+status+messages" alt="Typing SVG" />

<br/>

[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.js.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![yt-dlp](https://img.shields.io/badge/yt--dlp-powered-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://github.com/yt-dlp/yt-dlp)
[![License](https://img.shields.io/badge/License-Proprietary-red?style=for-the-badge)](LICENSE)

[![Stars](https://img.shields.io/github/stars/itzadanplayzz/AetherDL?style=flat-square&color=FFD700)](https://github.com/itzadanplayzz/AetherDL/stargazers)
[![Forks](https://img.shields.io/github/forks/itzadanplayzz/AetherDL?style=flat-square&color=9B8CFF)](https://github.com/itzadanplayzz/AetherDL/network/members)
[![Last commit](https://img.shields.io/github/last-commit/itzadanplayzz/AetherDL?style=flat-square&color=00C853)](https://github.com/itzadanplayzz/AetherDL/commits/main)
[![Repo size](https://img.shields.io/github/repo-size/itzadanplayzz/AetherDL?style=flat-square&color=FF6EC7)](https://github.com/itzadanplayzz/AetherDL)

**A Discord downloader bot for TikTok, Instagram, YouTube, X, Facebook, Reddit, and Pinterest.**
Paste a link in chat or use a slash command — the video lands right back in Discord.

</div>

---

## ✨ Features

| | |
|---|---|
| 🔍 **Auto-detect** | Paste a media link in chat; the bot processes it and sends the result automatically |
| 🎞️ **Original resolution** | Videos are fetched at their native quality, with optional resolution picks from 144p to 2160p |
| 📎 **Direct file** | Videos up to 25 MB arrive as playable Discord attachments; larger ones come as a download button |
| 🌐 **HD hosting** | Merged HD renders over 25 MB are uploaded to file hosting and delivered as a link |
| 🧹 **Tidy channel** | Status messages clean themselves up — the hourglass vanishes when done, the checkmark after 30 minutes |
| 🔒 **Private by default** | Your link message is deleted once the result is sent, so nobody sees who asked |
| 🏷️ **Tag support** | Optionally tag a user on the download result |

## 🎮 Commands

| Command | Description |
|---|---|
| `/use <link>` | Download a video (optional `resolusi`: 144p – 2160p, empty = original) |
| `/usemp4 <link>` | Download as MP4 (optional `resolusi`) |
| `/usemp3 <link>` | Download the audio as MP3 |
| `/picture <link>` | Grab the largest available thumbnail / picture |

**Supported platforms:** TikTok · Instagram · YouTube · X/Twitter · Facebook · Reddit · Pinterest

## 🚀 Quick Start

```bash
git clone https://github.com/itzadanplayzz/AetherDL.git
cd AetherDL
npm install
```

Create a `.env` file in the project root:

```env
BOT_TOKEN=your-discord-bot-token
```

Then run it:

```bash
node Index.js
```

> **Requirements:** Node.js 18+, `ffmpeg`, and `yt-dlp` on the host. Never commit your bot token — `.env` is already gitignored.

## 🧰 Tech Stack

<div align="center">

<img src="https://skillicons.dev/icons?i=nodejs,js,discord,github,vscode&theme=dark" alt="Tech stack" />

<br/><br/>

`discord.js v14` · `yt-dlp` · `ffmpeg` · `tikwm` fallback

</div>

## 🙏 Credits

- Developed and maintained by **[itzadanplayzz](https://github.com/itzadanplayzz)**

## 📄 License

Proprietary — all rights reserved. This code is published for viewing only; using, copying, modifying, or distributing it without prior written permission from the copyright holder is not allowed. See [LICENSE](LICENSE). Want permission to use it? Open an [issue](https://github.com/itzadanplayzz/AetherDL/issues) and ask.

<div align="center">

**⭐ If AetherDL saved you a download, drop a star!**

</div>
