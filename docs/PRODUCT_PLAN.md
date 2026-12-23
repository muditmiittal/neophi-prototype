# Product plan

Save a link from any app, see it in the Inbox immediately, and find it again by its source or by something you remember. The current name is configurable. Android and iOS are the primary clients. The existing browser prototype remains an installable demo and shares the same capture and library code.

This plan uses [PRODUCT.md](../PRODUCT.md), [Today loop](TODAY_LOOP.md), [public-site notes](PUBLIC_SITE_NOTES.md) and [PR #14](https://github.com/muditmiittal/neophi-prototype/pull/14). PR #14 supplies Inbox triage, bookmarks import, platform views and detail fallbacks. Its description cites the December SCREEN_SPEC and CAPTURE_FLOW research pack. The four named standalone specs were unavailable in the repository and its fetched history.

## Features and screens

| Screen or entry point | Foundation behavior |
| --- | --- |
| Android share sheet and iOS Share extension | Receive a URL or shared text, queue it durably on the device, and add the link to the Inbox when the app processes the queue. |
| Save sheet | Paste a URL or shared text, add exact notes or attach a user-owned file, and save locally before preview work. |
| Inbox | Keep, move or archive one save at a time with undo. Auto-detect its source and retain the existing reversible category suggestions. |
| Today | Show local reminders, resurfacing, and recent shares. |
| Library and source views | Browse categories, projects and detected platforms. Cards show available preview data or a plain fallback. |
| Detail | Show link, exact user notes, tags, source status, optional screenshot and triage controls. Open supported Instagram and Facebook embeds only on request. |
| Search | Query title, note, tags and URL with a platform filter. Preserve the prototype's existing date and evidence search. |
| Settings | Import browser bookmarks offline, export the library as JSON or CSV, restore a JSON export, control features, and open the Pro placeholder. |
| Pro | Show the Free and Pro tiers. Billing and cloud sync remain inactive in this build. |

## Data model

The portable Save fields are `id`, `url`, `platform`, `title`, `description`, `imageUrl`, `note`, `tags`, `collectionIds`, `createdAt`, `updatedAt`, `archived` and `sourceStatus`. URLs and preview fields can be null. Uploads and the existing prototype keep their additional fields for original notes, projects, categories, attachments, triage, reminders and evidence. Collections map to existing project IDs. The Inbox state lives on the save and archive status is derived from it.

Local schema migrations preserve existing records and normalize policy-sensitive fields. A repository owns durable commits, and an independent cloud adapter will eventually exchange data with a backend. User notes stay verbatim. Meta saves keep the source link, user notes and the user's screenshot, along with local filing and bookkeeping fields. Preview metadata from permitted sources can be cached locally and rebuilt from the source.

## Build order

1. Start from PR #14 and verify its Inbox and import behavior.
2. Add the portable Save projection, offline repository and migrations, then define the cloud adapter boundary.
3. Unify native shares, installed Android web shares and clipboard capture around URL normalization and platform detection.
4. Add bounded metadata fetching, local caching and fallback cards. Enforce the Meta policy across capture, migration and rendering.
5. Index local search fields and add platform filters. Preserve the existing import and offer portable exports.
6. Add Free and Pro entitlements, a paywall placeholder, and neutral UI tokens.
7. Run unit, lint, build and browser checks. Document native verification and remaining work in STATUS.
