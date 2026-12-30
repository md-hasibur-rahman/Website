# FileForge — Universal Personal File Storage & Management Platform

FileForge is a private, API-first personal file ecosystem featuring a responsive Pure Obsidian gallery web client backed by a modular Express REST API (`/api/v1`) and PostgreSQL database. It separates logical file metadata, generated previews, and storage provider adapters so future Android, Windows, macOS, and iOS clients share the exact same library, links, and storage connections.

## User Review & Critical Decisions

> [!IMPORTANT]
> **Confirmed Alignment**: All four architectural decisions from the discovery interview are locked in below. Approving this plan proceeds directly to setup and full-stack build.

- **Confirmed Decision 1 — Backend & Database Stack**: Full-stack Express + TypeScript server backed by PostgreSQL (Cloud SQL for PostgreSQL via Drizzle ORM), engineered with clean modular interfaces so the API and storage adapters can later port cleanly to Cloudflare Workers, Neon, and R2.
- **Confirmed Decision 2 — Initial Delivery Scope**: Complete core application (Gallery, Albums, Links, Settings, Upload Manager, Universal Preview Engine, OpenAPI spec) plus real GitHub OAuth/PAT storage integration and real Telegram Bot API + MTProto User Session setup and routing flows.
- **Confirmed Decision 3 — Visual Aesthetic**: Pure Obsidian minimal gallery—deep black and charcoal surfaces in Dark theme, crisp white and soft neutral greys in Light theme, plus System auto-sync.
- **Confirmed Decision 4 — Authentication & Access**: Private Google owner sign-in (via Firebase Authentication provisioned alongside Cloud SQL), GitHub OAuth (popup flow with server-side token exchange), and revocable SHA-256-hashed API tokens for external native apps.

> [!NOTE]
> **External Credentials & Consent**: When building begins, AI Studio will prompt you to approve provisioning PostgreSQL and Firebase Auth. GitHub OAuth requires adding `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in **Settings → Secrets** and registering the live callback URLs; Telegram Bot and MTProto features connect dynamically once you provide your bot token or API credentials in the in-app Storage Connections panel. No mock uploads or fake success states are ever simulated for disconnected providers.

---

## 1. Overview & Core Concept

- **What It Does**: FileForge lets you upload, preview, organize, search, and securely share any file type (images, videos, audio, APKs, AABs, EXEs, PDFs, Office docs, archives, JSON/text, and raw binaries) across multiple independent storage backends—starting with the built-in encrypted Local Vault, GitHub repositories/releases, Telegram Bot API, and Telegram MTProto User Session.
- **Target Audience / Persona**: A single private owner who treats FileForge as their personal cross-device file vault and API hub, accessible from phone, tablet, and desktop browsers today and native clients tomorrow.
- **Key Value**: One serene, gallery-first library where every file's thumbnail, technical metadata (including real APK app name, package, version, SDK levels, and extracted icon where present), and custom download link (`/d/:slug`, `/preview/:id`, `/embed/:id`) remain fast and independent of whichever storage provider holds the original binary.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Private Owner Gate & First Run**: Opening FileForge presents a quiet, Obsidian-framed owner sign-in screen featuring Google Sign-In. Once authenticated, the user lands directly on the Gallery with zero arrival popups or clutter.
2. **Gallery Discovery & Media Inspection**: Filter via a single-line category bar (All, Photos, Videos, Audio, Apps, Documents, Archives, Other), toggle Grid or List view with smooth Framer Motion layout transitions, sort, search instantaneously, or enter multi-select mode for bulk move, delete, or share-link creation. Clicking any card opens a full-screen lightbox / inspector showing zoomable previews, file signature verification, extracted metadata, multi-location storage breakdown, and one-click link generation.
3. **Upload Queue & Provider Routing**: A floating circular Upload button (plus full-window drag-and-drop overlay) opens the Upload Manager drawer/sheet. Users select one or many files (or folders), choose Automatic routing or a specific connected storage provider (Local Vault, GitHub, Telegram Bot, Telegram User Session), pick an optional destination album, and monitor per-file progress, transfer speed, ETA, cancel, and retry controls.
4. **Albums Organization**: Create, rename, and delete folders and custom collections, view automatic cover collages, drag or assign files in bulk, and drill seamlessly into filtered album views.
5. **Download Links Hub**: Generate custom `/d/{slug}`, `/d/{fileId}`, `/preview/{fileId}`, and `/embed/{fileId}` links with optional expiration, password protection, and download count caps. Manage All, Active, Expired, and Revoked links, copy URLs, inspect download counts, regenerate slugs, or revoke instantly.
6. **Settings & Storage Connections**: Organize settings into five clean sections: Appearance (Dark / Light / System + motion preference), Storage Connections (real connection cards for Local Vault, GitHub OAuth, GitHub PAT with repository browser & rate-limit readout, Telegram Bot API token verifier & notification settings, Telegram MTProto 3-step phone/code/2FA wizard, and Smart Telegram Router rules), Upload Preferences, Security (API client apps, API token creation/revocation, active sessions, audit log), and Account (profile & sign out).

### Visual Identity & Theme

- **Aesthetic Direction**: Pure Obsidian minimal gallery—inspired by high-craft mobile photography apps and monochrome editorial archives. Media thumbnails supply all color; chrome stays hushed, crisp, and invisible.
- **Color Palette & Tokens** (CSS custom properties + Tailwind v4 `@custom-variant dark`):
  - *Dark Theme (Default)*: Canvas `#050505` (pure obsidian), elevated surface `#111113`, secondary surface `#18181b`, hairline borders `#27272a`, primary text `#f4f4f5`, muted metadata `#a1a1aa`, primary CTA solid `#f4f4f5` with `#09090b` text.
  - *Light Theme*: Canvas `#ffffff` (crisp white), elevated surface `#f5f5f7`, secondary surface `#ececef`, hairline borders `#e4e4e7`, primary text `#09090b`, muted metadata `#71717a`, primary CTA solid `#09090b` with `#fafafa` text.
  - *Restrained Semantic Accents*: Used solely when paired with explicit text labels/icons for real transfer/provider states (emerald for Ready/Connected, amber for Processing/Rate-limited, rose for Failed/Revoked, cobalt `#3b82f6` only for active focus/selection highlights).
- **Typography & Hierarchy**:
  - *Display / Headings*: `Plus Jakarta Sans` (tight tracking, Semibold 600, `text-wrap: balance`).
  - *Body Prose & Controls*: `DM Sans` (Regular 400 / Medium 500, crisp legibility, dark-mode optical tracking compensation).
  - *Technical Metadata & Slugs*: `JetBrains Mono` with `tabular-nums` for file sizes, download counters, API endpoints, package names, and hashes.
- **Spatial Rhythm & Zero-Pill Discipline**:
  - Adaptive dual architecture: On **mobile** (`< 768px`), compact top search/brand header + full-bleed 2–3 column thumbnail grid + fixed bottom 4-tab bar (`Gallery`, `Albums`, `Links`, `Settings`) + floating upload trigger (keeping aggregate sticky chrome ≤ 15% of viewport height and touch targets ≥ 44×44px). On **desktop** (`≥ 1024px`), sleek collapsible navigation rail (or clean 3-zone top bar on tablet) paired with an expansive 4–6 column virtualized gallery canvas and slide-over inspector drawer.
  - Static metadata (file size, type, storage provider, date, counts) renders as clean unboxed text separated by `·`—never pill badge sandwiches, thick left accent stripes, code-comment headers (`//`), or fake pulsing status dots.

### Interactive Feedback & Motion

- **Framer Motion System**: Compositor-only (`transform`, `opacity`) animations respecting `prefers-reduced-motion` and the in-app animation toggle:
  - Animated route transitions across Gallery, Albums, Links, and Settings.
  - Shared-element transitions when switching Grid ↔ List views and active filter indicator underline/pill.
  - Staggered subtle gallery reveals, blur-to-sharp thumbnail decoding, smooth lightbox zoom/backdrop, spring bottom sheets on mobile, floating upload button press physics, animated progress bars, and drag-and-drop dropzone elevation.
  - Skeleton placeholders during data fetches, clean contextual empty states, inline error banners, and subtle completion toasts.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — PostgreSQL + Modular Adapter Architecture**
  - *Chosen Approach*: Use Cloud SQL for PostgreSQL with Drizzle ORM and discrete `SQL_*` Unix socket pooling behind a repository/service layer, plus a standardized `StorageProviderAdapter` interface (`connect`, `disconnect`, `upload`, `download`, `delete`, `getMetadata`, `getStatus`).
  - *Why*: Delivers a real, relational, queryable production database immediately inside this runtime with strict foreign keys, transactions, and zero mock data, while keeping business logic cleanly portable to Cloudflare Workers/Neon/R2 later.
  - *Alternatives Considered*: Browser-only `localStorage` or static JSON mocks were rejected because the platform requires real server-side auth, encrypted secrets, API tokens, and multi-client sharing.

- **Decision 2 — Local Vault + Real External Provider Adapters**
  - *Chosen Approach*: Ship an active **Local Vault** disk adapter immediately (so real file uploads, magic-byte inspection, preview extraction, streaming downloads, and `/d/:slug` links work right away without waiting for external keys), alongside real **GitHub OAuth/PAT**, **Telegram Bot API**, and **Telegram MTProto** adapter implementations gated on valid credentials.
  - *Why*: Guarantees zero fake uploads and complete end-to-end functionality on day one, while letting you activate GitHub and Telegram providers seamlessly from Settings without code changes.

- **Decision 3 — Server-Side Universal Preview Engine**
  - *Chosen Approach*: Run file inspection inside the backend using binary magic-byte detection, pure TypeScript archive/APK manifest readers (parsing ZIP central directories safely with anti-bomb/path-traversal limits and extracting Android manifest metadata/icons when present), PDF/JSON/TXT/document metadata parsers, and client/server image dimension & thumbnail generation—storing previews separately on disk (R2-compatible interface) and metadata in PostgreSQL.
  - *Why*: Previews load quickly in the gallery even when the original binary lives on GitHub or Telegram, without exposing provider tokens or downloading huge files repeatedly. Heavy video transcoding (e.g., `ffmpeg`) surfaces graceful metadata extraction and clear fallback poster cards if native binaries aren't present in the container.

- **Decision 4 — Encryption at Rest & Owner Security**
  - *Chosen Approach*: Encrypt stored GitHub PATs, OAuth tokens, Telegram bot tokens, and future MTProto session strings with **AES-256-GCM** using a server-side key (`FILEFORGE_ENCRYPTION_KEY`, falling back cleanly in dev only with a loud server warning and never logging secrets). Hash external app API tokens and download link passwords using strong one-way hashing (SHA-256 for random high-entropy API tokens, `crypto.scrypt` for user link passwords). Enforce strict `Origin` header validation on cookie-authenticated mutations.
  - *Why*: Keeps provider credentials and private files fully isolated from browser bundles and public URLs.

- **Decision 5 — Efficient Large-Library Rendering**
  - *Chosen Approach*: Cursor/offset paginated `/api/v1/files` API combined with lightweight client-side virtualized/windowed row rendering and lazy `loading="lazy"` thumbnail decoding with skeleton/fallback containers.
  - *Why*: Ensures smooth 60 FPS scrolling even with thousands of cataloged files on low-resource phones.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### System Architecture Diagram

```text
┌────────────────────────────────────────────────────────────────────────┐
│                     CLIENT ECOSYSTEM (Shared /api/v1)                  │
│  ┌────────────────────────────────────┐   ┌─────────────────────────┐  │
│  │  FileForge Web App (React + Vite)  │   │ Future Native Clients   │  │
│  │  Gallery · Albums · Links · Setting│   │ Android · Win · macOS   │  │
│  │  Upload Drawer · Lightbox · Themes │   │ (Bearer API Tokens)     │  │
│  └─────────────────┬──────────────────┘   └────────────┬────────────┘  │
└────────────────────┼───────────────────────────────────┼───────────────┘
                     │ Firebase ID Token / Cookie / API Token
                     ▼
┌────────────────────────────────────────────────────────────────────────┐
│               EXPRESS API SERVER (/api/v1 + OpenAPI 3.1)               │
│  ┌─────────────────┐  ┌──────────────────┐  ┌───────────────────────┐  │
│  │ Auth & Security │  │ File & Link Core │  │ Universal Preview     │  │
│  │ • Firebase JWT  │  │ • Magic-byte ID  │  │ • Image / Dim / Thumb │  │
│  │ • GitHub OAuth  │  │ • Upload Queue   │  │ • APK Manifest & Icon │  │
│  │ • API Tokens    │  │ • /d/:slug Stream│  │ • ZIP Safe Inspector  │  │
│  │ • AES-256-GCM   │  │ • Audit Logging  │  │ • PDF / Text / Audio  │  │
│  └────────┬────────┘  └────────┬─────────┘  └───────────┬───────────┘  │
│           └────────────────────┼────────────────────────┘              │
│                                ▼                                       │
│               ┌────────────────────────────────┐                       │
│               │   Storage Provider Router      │                       │
│               │  • Local Vault (Active Disk)   │                       │
│               │  • GitHub OAuth / PAT REST     │                       │
│               │  • Telegram Bot API Engine     │                       │
│               │  • Telegram MTProto Adapter    │                       │
│               └────────┬───────────────────────┘                       │
└────────────────────────┼───────────────────────────────────────────────┘
                         │
          ┌──────────────┴──────────────┐
          ▼                             ▼
┌───────────────────┐         ┌────────────────────────┐
│ PostgreSQL (Cloud │         │ Object & Preview Store │
│ SQL + Drizzle)    │         │ (Local R2-Compatible   │
│ 16 Normalized     │         │  Disk + External       │
│ Tables & Indexes  │         │  GitHub / Telegram)    │
└───────────────────┘         └────────────────────────┘
```

### Data Model & Entities (PostgreSQL via Drizzle ORM)

- **Identity & Settings**: `users` (Firebase UID, email, display name, owner flag), `user_settings` (theme, reduced motion, default provider, upload concurrency, retries, default folder), `audit_logs` (security & mutation trail).
- **Library & Organization**: `folders` (hierarchical nesting), `albums` (curated collections with optional cover file), `files` (logical file record: name, category, verified MIME, size, SHA-256 checksum for duplicate detection, lifecycle status `uploading | processing | ready | failed | missing | unavailable`), `file_locations` (maps one logical file to one or more storage backends + remote identifiers/paths/file_ids), `file_metadata` (dimensions, duration, artist, album, PDF pages/title, APK package/version/SDKs, archive entry list), `file_previews` (independent preview object key, MIME, blur placeholder, status).
- **Sharing & Transfers**: `download_links` (custom slug, mode `download | preview | embed`, optional scrypt password hash, expiration timestamp, max downloads, download counter, revoked flag), `upload_jobs` (chunked progress, bytes uploaded, target provider, retry count, error details), `processing_jobs` (preview extraction status and retries).
- **Providers & External API**: `storage_providers` (registry of supported adapters), `provider_accounts` (encrypted credentials, account label, repo/bot metadata, status, rate-limit snapshot), `api_clients` (registered external apps), `api_tokens` (hashed tokens, scopes, last-used timestamp, expiration, revoked flag).

### Interactive Component & State Mapping

- **Theme & Auth Provider Shell**: Synchronizes `Dark | Light | System` theme via `.dark` class on `<html>` (persisted locally and synced to `/api/v1/settings` when signed in), listens to Firebase Auth state, refreshes short-lived ID tokens automatically on API calls (`authFetch`), and exposes owner session state to all views.
- **Gallery View**: Queries `GET /api/v1/files` with category, search, sort, album, and pagination parameters. Grid/List toggles smoothly animate via Framer Motion. Checkbox selection drives a contextual bottom action bar (Move to Album, Generate Link, Delete). Clicking a tile opens the Lightbox/Inspector modal wired to Rename (`PATCH`), Move, Download (`/d/:id`), Re-run Preview (`POST /preview`), Create Link (`POST /links`), and Delete (`DELETE`).
- **Upload Manager Drawer**: Tracks an active client-side queue synced with `/api/v1/upload-jobs`. Streams files via `multipart/form-data` (and chunked upload endpoints for large files where supported) with real `XMLHttpRequest` upload progress events, live speed/ETA calculation, abort controller cancellation, retry, and automatic Gallery refresh upon completion.
- **Albums View**: Handles CRUD (`GET/POST/PATCH/DELETE /api/v1/albums`), displays file counts and cover thumbnails, and navigates into filtered Gallery views.
- **Links View**: Lists all links segmented by status (`All`, `Active`, `Expired`, `Revoked`), opens the Link Customizer modal (`slug`, `mode`, `password`, `expiresAt`, `maxDownloads`), supports clipboard copy, regenerate, and instant revoke.
- **Settings View**: Clean tabbed/anchored sections with working forms:
  - *GitHub OAuth*: Popup trigger calling `/api/auth/github/url`, strict same-origin `postMessage` listener, callback handler at `/auth/callback` (and `/auth/callback/`) storing the encrypted token server-side, plus live repo browser & rate-limit check.
  - *GitHub PAT*: Encrypted token submission, live validation against GitHub API, default repo/branch selector, release asset toggle.
  - *Telegram Bot API*: Encrypted bot token submission, real `getMe` connection test, test message sender, default chat ID config, small-upload routing rules.
  - *Telegram User Session (MTProto)*: Transparent setup guide for `api_id`/`api_hash`, multi-step phone → verification code → 2FA password flow wired to a modular backend session adapter (never logs codes or 2FA passwords; clearly reports when the MTProto runtime worker or credentials need activation).
  - *Smart Telegram Router*: Configurable rule matrix routing large uploads, personal downloads, notifications, bot commands, and small uploads with manual override option.
  - *API Applications & Tokens*: Register client apps (`Android`, `Windows`, `macOS`, `iOS`, `CLI`), mint scoped tokens shown once with copy button, revoke individually, and inspect the live OpenAPI 3.1 JSON spec.

### Key API Surface (`/api/v1`)

- `GET /api/v1/openapi.json` — Complete OpenAPI 3.1 specification for future native clients.
- `GET/POST /api/v1/files`, `GET/PATCH/DELETE /api/v1/files/:id`, `POST /api/v1/files/upload`, `POST /api/v1/files/upload/init` & `.../chunk`, `POST /api/v1/files/:id/preview`, `GET /api/v1/files/:id/metadata`, `GET /api/v1/files/:id/thumbnail`, `POST /api/v1/files/bulk`.
- `GET/POST/PATCH/DELETE /api/v1/albums` & `POST /api/v1/albums/:id/files`.
- `GET/POST/PATCH/DELETE /api/v1/links` + public gated resolution routes `GET /d/:slug`, `GET /preview/:fileId`, `GET /embed/:fileId` (enforcing expiration, max downloads, revocation, and password verification without exposing upstream secrets).
- `GET /api/v1/storage/providers`, `POST /api/v1/storage/connect`, `DELETE /api/v1/storage/:id`, `POST /api/v1/storage/github/verify`, `GET /api/v1/storage/github/repos`, `POST /api/v1/storage/telegram-bot/test`, `POST /api/v1/storage/telegram-bot/notify`.
- `GET /api/auth/url`, `GET /auth/callback` (and `/auth/callback/`), `GET /api/auth/status`, `POST /api/auth/logout` (GitHub OAuth popup flow).
- `GET /api/v1/upload-jobs`, `GET /api/v1/upload-jobs/:id`.
- `GET/POST/DELETE /api/v1/apps`, `POST /api/v1/apps/:id/tokens`, `DELETE /api/v1/tokens/:id`.
- `GET/PATCH /api/v1/settings`, `GET /api/v1/audit-logs`.
