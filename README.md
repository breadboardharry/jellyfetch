# jellyfetch

A command-line tool that downloads movies and series from supported streaming
sites. Paste a page link, and jellyfetch opens it in a hidden browser, finds
the video, and saves it as an `.mp4` named the way
[Jellyfin](https://jellyfin.org/docs/general/server/media/movies) expects.

> Only download videos you have the right to download.

## Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| [Node.js](https://nodejs.org/) | 22 or newer | |
| [pnpm](https://pnpm.io/installation) | 10 | `corepack enable` installs the version pinned in `package.json` |
| [ffmpeg](https://ffmpeg.org/download.html) | any recent | Must be on your `PATH`. Used for HLS (`.m3u8`) streams. On Windows: `winget install Gyan.FFmpeg` |
| curl | any recent | Built into Windows 10/11 (`curl.exe`), macOS and most Linux distributions. Used for `.mp4` files |
| Google Chrome or Microsoft Edge | any | Used as the hidden browser. If neither is installed, run `pnpm exec playwright install chromium` |

## Install

```sh
git clone <repository-url> jellyfetch
cd jellyfetch
corepack enable      # once, if pnpm isn't installed yet
pnpm install
```

## Run

```sh
pnpm dev             # build, then start
```

Or build once and start the compiled version:

```sh
pnpm build
pnpm start
```

`pnpm clean` deletes the build output (`dist/`).

## Usage

The program opens on a main menu:

- **Download**: paste a movie or series link. The program finds the video,
  downloads it, then asks for the next link.
- **Settings**: change the download folder.
- **Quit**

### Keys

| Key | Where | What it does |
| --- | --- | --- |
| `Esc` | Anywhere | Goes back to the main menu. A running download is cancelled and its partial file deleted |
| `Ctrl+C` | During a search or download | Cancels just that step. In a series, stops the series |
| `Ctrl+C` | At a prompt | Quits the program |

### Where files are saved

By default, videos go to your OS **Downloads** folder (on Windows, the folder
set in Explorer, even if you moved it to another drive). Change it in
**Settings**. The choice is saved in:

- Windows: `%APPDATA%\jellyfetch\settings.json`
- Linux / macOS: `~/.config/jellyfetch/settings.json`

Files are named in Jellyfin's format:

- Movies: `Title (Year).mp4`, e.g. `Le Jeu (2018).mp4`
- Series: `Show/Season 01/Show S01E01.mp4`

Names come from the site (API data or page title), with accents, "Streaming",
"VF", "Saison 1"… removed. You're only asked for a name when that file already
exists, or when no title was found.

## Supported sites

### kranab.*

The page plays an HLS stream. The program waits for the first `.m3u8` request
the page makes, then downloads it with ffmpeg, sending the playlist's site as
`Referer` and `Origin`.

### webflix.*

- **Movies**: the page calls `/api/fastflux`, whose answer holds the video
  link in `data.url`.
- **Series** (links under `/series/`): the page calls
  `/api/series-season-discovery`, which lists every episode. You pick the
  seasons (all are selected by default). If the site announces more episodes
  than it lists, the program warns you and asks whether to continue. Episodes
  already on disk are skipped, so you can re-run a series to fetch what's
  missing.

Each video link is then **resolved** into a direct download link:

- `blinkflux.*` links are used as they are;
- other links go through a video proxy:
  `https://falzey.lol/api/video_proxy.php?file=<path>&cdn=<host>`.

The resolver answers with a redirect to the real file. The program follows it
without downloading anything, then downloads the final link with curl.

## How it works

1. **Main menu** (`src/index.ts`): the program starts a hidden browser
   (Playwright, using your installed Chrome or Edge) and shows the menu.
2. **Provider** (`src/providers/`): the link's hostname picks the provider
   that knows the site, e.g. `kranab.*` or `webflix.*`.
3. **Watch the page** (`src/browser.ts`): the provider opens the page in the
   hidden browser and watches its network traffic until the request or API
   answer it needs shows up. It stops as soon as it's found, or 15 seconds
   after the page has loaded.
4. **Name** (`src/download.ts`): a Jellyfin-style file name is built from the
   title and year.
5. **Download** (`src/download.ts`, `src/ui.ts`): ffmpeg (HLS) or curl (mp4)
   runs in the background. A spinner shows the tool's last 5 output lines.
6. **Stall detection**: if the file doesn't grow for 30 seconds, the download
   is restarted, up to 5 times. curl resumes where it stopped; ffmpeg starts
   over.

### Project structure

```
src/
├── index.ts              Main menu, Download and Settings screens
├── navigation.ts         Esc / Ctrl+C handling
├── settings.ts           Settings file and the OS Downloads folder
├── browser.ts            Hidden browser: watch a page's requests and responses
├── download.ts           File names, ffmpeg/curl downloads, stall detection
├── ui.ts                 Spinners and prompts
├── flows/
│   └── hls.ts            Generic flow: first .m3u8 on a page → ffmpeg
└── providers/
    ├── types.ts          The VideoProvider interface
    ├── index.ts          List of providers
    ├── kranab.ts
    └── webflix/
        ├── index.ts      Movie or series?
        ├── movie.ts
        ├── series.ts
        ├── resolve.ts    Video link → direct download link
        └── host.ts
```

### Adding a site

1. Create `src/providers/<site>.ts` that exports a `VideoProvider`:

   ```ts
   import { downloadFirstM3u8 } from "../flows/hls.js";
   import type { VideoProvider } from "./types.js";

   export const mysite: VideoProvider = {
     name: "My site",
     hostPattern: "mysite.*",
     matches: (url) => /^(?:www\.)?mysite\./i.test(url.hostname),
     handle: (url, context) => downloadFirstM3u8(url, context),
   };
   ```

   If the site plays a single `.m3u8`, `downloadFirstM3u8` does everything.
   Otherwise, write your own `handle` using the helpers in `browser.ts`
   (`findFirstM3u8`, `findJsonResponse`), `download.ts` (`downloadHls`,
   `downloadFile`, `jellyfinName`) and `ui.ts` (`promptAndDownload`).

2. Add it to the list in `src/providers/index.ts`.

## Environment variables

All optional:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DOWNLOAD_DIR` | OS Downloads folder | Default download folder when none is saved in Settings |
| `STALL_SECONDS` | `30` | Seconds without progress before a download is restarted |
| `VIDEO_PROXY_API` | `https://falzey.lol/api/video_proxy.php` | Video proxy used by webflix |
| `JELLYFETCH_SETTINGS_FILE` | see above | Use another settings file |
| `JELLYFETCH_DEBUG` | not set | Set to `1` to print the page titles the program reads |

In PowerShell: `$env:JELLYFETCH_DEBUG=1; pnpm dev`.

## Troubleshooting

- **`ffmpeg was not found` / `curl.exe was not found`**: install it and make
  sure it's on your `PATH` (open a new terminal after installing).
- **The browser doesn't start**: install Chrome or Edge, or run
  `pnpm exec playwright install chromium`.
- **"No .m3u8 request found" / "The page didn't call /api/…"**: some players
  only load the video after you press play, or the site changed. Open the page
  in your own browser and check the Network tab.
- **Wrong movie or series name**: run with `JELLYFETCH_DEBUG=1` to see the page title
  the program read.
