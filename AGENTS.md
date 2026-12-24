# itzDownloader Desktop

Windows media downloader: Electron 37 (CommonJS, `electron/`) + React 18 / Vite 6 (ESM, `src/`), driving yt-dlp and FFmpeg as child processes. UI text, docs and release notes are in English, without emojis.

## Commands
- `npm start`: dev app with hot reload
- `npm test`: unit tests (`node --test`, about 1 s, no network)
- `npm run build`: renderer only, into `dist/`; `npx electron .` then runs it if nothing listens on port 5173
- `npm run dist`: installer + portable + `latest.yml` in `release/`
- `npm run release -- notes.md`: publishes the built files with `gh`

There is no linter or type checker: run the tests, build, and try the app.

## Map
- `electron/main.js`: windows, IPC handlers, CSP. `preload.js`: the whole renderer API (`window.itzDownloaderAPI`)
- `electron/downloader.js`: inspect, start and cancel jobs, FFmpeg conversion, retries
- `electron/lib/ytdlp.js`: pure functions: presets, yt-dlp arguments, custom flag filter, output and error parsing
- `electron/lib/providers.js`: Spotify (embed page) and TikTok (TikWM) metadata
- `electron/lib/media-url.js`: domain whitelist and URL validation. `lib/http.js`: file downloads
- `electron/engine-manager.js`: finds, installs and updates yt-dlp/FFmpeg, probes GPU encoders
- `electron/updater.js`: app updates from GitHub releases
- `src/App.jsx`: queue state, playlist scheduling, IPC events. `src/tabs/`: one file per tab
- `src/hooks/useSettings.js`: settings and defaults (localStorage)
- `src/index.css` (tokens, layout), `src/styles/ui.css` (shared controls, popups, density)

## Rules that are easy to break
- The whitelist exists twice: `electron/lib/media-url.js` and `src/utils/platformDetect.js`. Change both; a test checks they agree.
- A job owns its files: on cancel delete only `job.createdFiles`, never scan the folder for `.part` files.
- The final path comes from the `[itz-file]` line yt-dlp prints. Never guess it from the newest file.
- Every step of a job must react to `job.abort` / `job.canceled`.
- `lib/http.js` uses an explicit read loop: `stream.pipeline` could hang when aborted.
- TikWM allows one request per second: keep its queue.
- `best_video` prefers H.264, so on YouTube it stops at 1080p. 4K goes through Advanced.
- `portable.unpackDirName: true` gives every launch its own temp folder. A fixed one is wiped by a second launch.
- WAV and WebM cannot embed thumbnails.
- Job statuses: `downloading`, `processing`, `converting`, then `completed`, `error` or `canceled`. The UI must handle all of them.
- Custom yt-dlp flags are filtered in `parseExtraArgs`: do not let through anything that runs programs, reads files or changes the output path.

## Design
- Use CSS variables, never fixed accent colors: 6 accents are selectable (`--gold-*` is the current accent, whatever its color). Text on an accent background is `var(--accent-contrast)`.
- Reuse `src/components/ui/`, `PresetCard`, `LogPanel` and the `popup-*` classes.
- Fonts are bundled (`@fontsource-variable`); the CSP blocks remote ones.
- Check UI changes with a dark-text accent (Gold), a light-text one (Rose) and the compact layout.

## Release
1. Bump the version with `npm version X.Y.Z --no-git-tag-version` and update it in `README.md`.
2. `npm test`, `npm run dist`, and try `release/win-unpacked`.
3. Commit, push `main`, then `npm run release -- notes.md` (sections: Fixed, New, Official Downloads).

Installed apps update themselves from the latest release, so a broken one reaches everybody. The updater finds files by the words `setup` and `portable`: keep the names. Builds are signed only if `CSC_KEY_PASSWORD` is set and `certs/itzcrih-codesign.pfx` exists; never commit either.
