# Share-In Public Link Audit (2026-12-23)

Tested public URLs without signing in. Meta platforms (Instagram and Facebook) were **never fetched** — per policy Neophi keeps only the link, the user's note, and the user's own screenshot.

| Source | Public URL Tested | HTTP / oEmbed Result | Title Got | Picture Got | Text Got | Missing |
| --- | --- | --- | --- | --- | --- | --- |
| **Instagram** | `https://www.instagram.com/p/Cx000000000/` | Blocked by Meta policy (not fetched) | None | None | None | Title, picture, caption (kept link + user note + user screenshot only) |
| **YouTube** | `https://www.youtube.com/watch?v=dQw4w9WgXcQ` | Page `200 text/html`, oEmbed `200` | `Rick Astley - Never Gonna Give You Up (Official Video) (4K Remaster)` | Yes | `Rick Astley` (author via oEmbed) | Nothing |
| **X** | `https://x.com/NASA/status/1845873828290982297` | Page `200 text/html`, oEmbed `404` | `"X"` (useless JS-shell title) | None | None | Real title, picture, tweet text |
| **Reddit** | `https://www.reddit.com/r/javascript/comments/1a1a1a/test/` | Page `403 text/html`, oEmbed `200` | Post title returned by oEmbed | None | Author name returned by oEmbed (previously dropped!) | Picture, body text |
| **Facebook** | `https://www.facebook.com/NASA/posts/10158000000000000` | Blocked by Meta policy (not fetched) | None | None | None | Title, picture, caption (kept link + user note + user screenshot only) |
| **Shop** | `https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html` | Page `200 text/html` | `A Light in the Attic \| Books to Scrape - Sandbox` | None | Book description meta tag | Product image (no `og:image`) |
| **News** | `https://www.bbc.com/news` | Page `200 text/html` | `BBC News - Breaking news, video and the latest top stories...` | Yes | Site description | Nothing |
| **PDF** | `https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf` | Page `200 application/pdf` | None (previously dropped) | None | None | Title, preview image, summary |

## The 5 Worst Cases Fixed on `agy/neophi-share-in`

1. **PDF links (`application/pdf`) returned empty previews** — now derives a readable title from the URL filename (e.g. `Annual Report 2026 (PDF)`) and stores an honest note: `"PDF file — no web preview available; link kept safely."`
2. **X / bot-gated JS-shell titles (`"X"`, `"Just a moment..."`, `"403 Forbidden"`) were accepted as real titles** — now filtered out so cards fall back honestly instead of showing `"X"` as the save title.
3. **Reddit oEmbed `author_name` was discarded when `description` was missing** — `readOEmbed()` now preserves `By <author_name>`.
4. **Shop/news pages using `twitter:*` meta tags instead of `og:*` lost title/description/image** — `readOpenGraph()` now falls back to `twitter:title`, `twitter:description`, and `twitter:image` / `twitter:image:src`.
5. **No honest fallback wording or inline title editing** — `PlainCard` now tells the user plainly when a site returned no preview (`"No preview from this site. Link kept safely."`, only after looking for one / `"Link kept only (add your title or note)"`), and `Detail.tsx` adds **Edit title** (`setCustomTitle`), which records a ledger entry and prevents background preview refreshes from overwriting the user's title.
