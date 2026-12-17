# ModernVid 2.0

A self-hosted video platform with a **custom-built HTML5 video player**, **adaptive HLS streaming** and a **player that every viewer can customise**. It was built from scratch as my MSc thesis at Dnipro University of Technology (graded 92/100).

![Watch page](docs/screenshots/watch-page.png)

## Highlights

- **Own video player, no playback libraries.** `<mv-player>` is a Web Component written in TypeScript on top of Media Source Extensions. It has its own HLS engine, adaptive quality, subtitles, chapters, A-B repeat, theater mode, picture-in-picture, preview thumbnails and a stats panel. It is 29.7 KB gzipped and has no runtime dependencies.
- **Proposed adaptive bitrate (ABR) algorithm.** It combines a throughput estimate, the buffer level and the viewer's preferences (Balanced / Best quality / Stable / Data saver). In 60 automated runs on 5 emulated networks it was the only one of 4 algorithms with **zero playback stalls**.
- **Fast transcoding pipeline.** FFmpeg produces HLS/CMAF in up to 4 qualities in a background worker, using an NVIDIA GPU (NVENC) when one is available. The lowest quality is published first, so a 5-minute 1080p60 video can be watched after **48 s instead of 22 min**.
- **Three-level player customisation.** System defaults → channel author → viewer. Authors can only style the player of their channel. Controls, hotkeys, quality and accessibility always belong to the viewer, who can turn the channel theme off.
- **Watch together.** Real-time rooms over WebSocket for up to 20 people, with chat, host controls and drift correction (the participants stay within about 0.1 s of each other).
- **Cloud storage on a free tier.** The browser uploads large files directly to an S3-compatible bucket (Backblaze B2, Cloudflare R2, MinIO) through pre-signed multipart URLs. Video segments are also served straight from the bucket, so media traffic never goes through the server.
- **Platform features.** Roles and moderation (reports, hiding, bans, audit log), likes, subscriptions, playlists, view analytics with an audience retention curve, content-based recommendations, public / unlisted / private videos and a mobile layout with touch gestures.

## Screenshots

| Player settings (look, layout editor) | Watch together |
|---|---|
| ![Player settings](docs/screenshots/player-settings.png) | ![Watch party](docs/screenshots/watch-party.png) |
| **Channel player theme** | **Channel analytics** |
| ![Channel theme](docs/screenshots/channel-theme.png) | ![Analytics](docs/screenshots/analytics.png) |

![Mobile layout](docs/screenshots/mobile.png)

*The demo content has Ukrainian titles. The interface is in English.*

## Architecture

```mermaid
flowchart LR
  B["Browser<br/>&lt;mv-player&gt;"] -- "pages, REST API, WebSocket" --> S["Web server<br/>Node.js + Express"]
  B -- "HLS segments, direct uploads<br/>(pre-signed URLs)" --> ST[("S3-compatible storage<br/>Backblaze B2")]
  S --> DB[("MongoDB")]
  S -- "signed links" --> ST
  W["Transcoding worker<br/>FFmpeg + NVENC"] -- "job queue" --> DB
  W -- "HLS / CMAF renditions" --> ST
```

- **Web server:** pages (EJS), authentication, REST API, signed storage links and the WebSocket endpoint for watch parties.
- **Transcoding worker:** takes jobs atomically from a MongoDB collection, so no message broker is needed. It runs inside the server process by default and can be started separately.
- **Storage layer:** one interface with two drivers, the local file system for development and S3 for deployment. The driver is chosen by `STORAGE_DRIVER`.

## Tech stack

| Area | Technologies |
|---|---|
| Back end | Node.js, Express, EJS, MongoDB / Mongoose, WebSocket (`ws`), JWT |
| Player | TypeScript, Web Components, Media Source Extensions / ManagedMediaSource, esbuild |
| Media | FFmpeg / FFprobe, HLS, CMAF (fMP4), H.264, NVENC, WebVTT |
| Storage | AWS SDK for S3, Backblaze B2, local file system |
| Quality | `node:test` (66 tests), Playwright, ESLint, TypeScript type checks, GitHub Actions, CodeQL |
| Deployment | Docker, docker compose, Cloudflare Tunnel |

## ABR experiment

Four algorithms were compared on the same test video in Chromium. Playwright controlled the browser, network conditions were emulated through the Chrome DevTools Protocol, and each run was repeated 3 times. The score is a linear QoE model: picture quality minus penalties for quality switches, stalls and startup delay.

| Network profile | Throughput | BBA | Hybrid | **Proposed** |
|---|---:|---:|---:|---:|
| Broadband (10 Mbit/s) | 35.9 | 27.7 | 28.8 | 28.8 |
| Slow (1.6 Mbit/s) | −4.1 | 4.1 | 4.6 | 1.5 |
| Step (8 → 1.5 → 8 Mbit/s) | 17.0 | 20.4 | 19.9 | **20.8** |
| Mobile (0.8–6 Mbit/s) | 9.2 | 17.9 | 17.5 | 17.4 |
| Dips (5 Mbit/s, drops to 0.3) | 18.8 | 19.3 | 20.2 | 19.8 |
| **Stalls on any profile** | yes | none | yes | **none** |

On the dips profile the proposed algorithm switched quality 2 times, compared with 6.7 for BBA, at a similar QoE.

## Getting started

Requirements: Node.js 20 or 22, and MongoDB (local or Atlas). FFmpeg is bundled through npm, and a system FFmpeg can be used instead with `FFMPEG_PATH`.

```bash
git clone https://github.com/Alni1/modern-vid.git
cd modern-vid
npm install
cp .env.example .env    # set MONGODB_URL and SECRET_KEY
npm start               # builds the player, then serves http://localhost:3000
```

To use an S3-compatible bucket instead of local storage, set `STORAGE_DRIVER=s3` and the `S3_*` values in `.env` (see `.env.example`), then run `npm run storage:setup` once to configure CORS for the bucket.

With Docker:

```bash
docker compose up -d                    # http://localhost:3000
docker compose --profile tunnel up -d   # plus a public https address through Cloudflare Tunnel
```

## Scripts

| Command | What it does |
|---|---|
| `npm start` | builds the player and starts the server |
| `npm test` | runs the unit tests for the server and the player |
| `npm run lint` | runs ESLint |
| `npm run typecheck:player` | runs the TypeScript checks for the player |
| `npm run watch:player` | rebuilds the player on change |
| `npm run storage:setup` | configures CORS for the bucket |
| `npm run storage:migrate` | copies local media into the bucket |
| `npm run make-admin` | gives a user the admin role |

## Project structure

```
app.js, bin/www        Express app and HTTP / WebSocket server
routes/                pages and REST API
middlewares/           auth, roles, input sanitising, private media
schemas/               MongoDB models
utils/storage/         local and S3 storage drivers
utils/transcoder/      job queue, bitrate ladder, FFmpeg HLS pipeline
utils/                 auth, party, analytics, recommendations, moderation, media checks
views/, public/        EJS templates, styles and client scripts
player/src/            MVPlayer: core, streaming, abr, config, ui
test/, player/test/    unit tests
```

## Security

- Access JWT plus a rotating refresh token in HttpOnly SameSite cookies, with reuse detection.
- Passwords hashed with bcrypt.
- Role checks on the server, and 404 for private media.
- CSP, an Origin check against CSRF, and NoSQL-injection sanitising.
- Uploads validated by their content with FFprobe, not by the file name.
- Rate limits on logins, uploads, comments, reports and chat.

The deployed system went through an external security test with no critical findings.
