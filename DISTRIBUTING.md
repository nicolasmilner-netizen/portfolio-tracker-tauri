# Building installers (Windows + macOS) via GitHub Actions

You don't need Rust or a build toolchain on any machine — GitHub builds the
installers in the cloud and attaches them to a Release you download from.

## One-time setup

1. **Create a GitHub repo** (private is fine) at <https://github.com/new>. Don't
   add a README/.gitignore — it's an empty repo.

2. **Push this project to it** (from the project folder):

   ```bash
   git remote add origin https://github.com/<your-username>/portfolio-tracker-tauri.git
   git push -u origin main
   ```

3. **Add two secrets** so login/sync works in the build:
   Repo → **Settings → Secrets and variables → Actions → New repository secret**,
   add these two (values are in your local `.env.local`):

   | Name | Value |
   |---|---|
   | `VITE_SUPABASE_URL` | `https://iebbngjpafbkbbyzavex.supabase.co` |
   | `VITE_SUPABASE_ANON_KEY` | `sb_publishable_…` (your publishable key) |

   These are the *publishable* (public, RLS-protected) key — safe to store as
   build secrets.

## Produce installers

- Repo → **Actions → "build" → Run workflow** (on `main`). It builds on Windows
  and macOS in parallel (~5–10 min the first time).
- When it finishes, open **Releases** (right sidebar). You'll find:
  - **Windows:** `Portfolio.Tracker_0.1.0_x64_en-US.msi` and a `…-setup.exe`
  - **macOS:** `Portfolio.Tracker_0.1.0_universal.dmg`
- Download the `.msi` on your Windows PC and run it. It's **unsigned**, so
  SmartScreen will warn → **More info → Run anyway**.

To cut a new versioned release later: bump `version` in `src-tauri/tauri.conf.json`
(and `package.json`), commit, push, and run the workflow again (or `git tag v0.2.0
&& git push --tags`).

## Notes

- The app has **cross-device sync** — install it on the Windows PC, sign in with
  your account, and your portfolios/trades sync down automatically. No need to
  copy any data file.
- Builds are unsigned (no paid code-signing). That's fine for personal use; the
  only friction is the one-time "Run anyway" / right-click-Open.
