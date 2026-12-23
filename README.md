# Neophi prototype

A public-site prototype and a local-first save-anything app for Android, iOS and the browser. Built-in sample saves are synthetic. Change the display name in `app.config.json`.

## Run it (PowerShell, from this folder)
```powershell
npm install
```
```powershell
npm run build
```
```powershell
$env:PORT = "4173"; node scripts/serve.mjs
```
Open http://localhost:4173 (site) and http://localhost:4173/app (demo app; choose "Load the full sample library"). For development use `npm run dev`.

## What is mock and what is real
- **Local:** capture, Inbox triage, previews when the source allows them, indexed search, bookmarks import, JSON and CSV exports, and the IndexedDB library.
- **Mock:** the AI. By default a deterministic mock provider writes the analysis for the samples and simple rules for anything new.
- **Optional real Gemini:** `server/index.mjs` calls `gemini-3.8-flash` and `gemini-embedding-2` (768 dimensions requested). It starts only with a key in your shell, never in a file:
```powershell
$env:GEMINI_API_KEY = Read-Host "paste your key"
```
```powershell
node server/index.mjs
```
The app detects the server on port 8787. Confirm the model ids and the embedding size against Google's current docs before trusting results (checked on 19 Nov: both model ids answer, and asking for 768 returns 768).

**No key allowed? (organisations that disallow API keys).** Use Google Cloud sign-in instead (needs `gcloud`):
```powershell
gcloud auth application-default login
```
```powershell
$env:NEOPHI_PROVIDER = "vertex"; $env:GOOGLE_CLOUD_PROJECT = "your-project-id"; node server/index.mjs
```
`/api/health` then shows `"provider":"vertex"`.
- **Instagram DM capture:** optional development webhook for links and notes. See [Meta capture](docs/META_CAPTURE.md).

## Mobile development

Run `npm run mobile:sync` to build the web assets and update the Android and iOS projects. See [Foundation status](docs/STATUS.md) for native build requirements and share-sheet checks, and [Product plan](docs/PRODUCT_PLAN.md) for the app model and scope.

## Checks
```powershell
npm run build
```
```powershell
npm test
```
```powershell
npm run lint
```
Screenshots: `node scripts/shots-app.mjs` (server running) writes to `SCREENSHOTS/`.
