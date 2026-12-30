# Forking FireBudget

Status: Current reference
Last updated: 2026-11-18
Applies to: anyone distributing a modified build of `desktop/`, and anyone running a modified release build on a computer that has, or will have, the official app

A distributed modified version must use a different name, a different icon and a different application identifier (which here includes the data directory name), and must stop using the project's services on `firebudget.org`. This page lists where those live in the source and what happens if one is left unchanged. Paths are relative to the repository root.

## Why the identifier and data directory matter

The app keeps data in two kinds of place, and each is decided by a different setting. Both must change.

The database, backups, MCP settings and MCP token do not depend on `tauri.conf.json`. Two hard-coded values in `desktop/src-tauri/src/app_env.rs` decide the data directory and reported identifier:

- `data_dir_name_for` returns the data directory name: `FireBudget` for production builds, `FireBudget Dev` for dev builds, `FireBudget Codex Test` for the Codex test mode. `desktop/src-tauri/src/db/connection.rs` joins it to the platform data folder (`~/Library/Application Support` on macOS, `%APPDATA%` on Windows, `$XDG_DATA_HOME` or `~/.local/share` on Linux). The database (`firebudget.db`), backups, `mcp-settings.json` and `mcp-token` (mode `0600`) live there.
- `app_identifier_for` returns `org.firebudget.app` (plus `.dev` and `.codex-test`), which `app_get_info` reports alongside `tauri.conf.json`'s `identifier`.

A fork that keeps `data_dir_name_for` opens the official app's data directory: it reads and writes the user's real budgets and shares the official app's agent access token. Changing only `identifier` in `tauri.conf.json` does not prevent this. Change `app_env.rs` as well.

The app runs its database migrations on every launch, without a backup. A modified build that adds a migration and still points at the official data directory changes the user's real database, and the official app may then fail on it. This applies to a build you make only for yourself too, whenever the official app has been, or later is, used on that computer.

Browser-side storage is the other place. The WebView's storage location comes from the Tauri `identifier` (the bundle identifier). It holds the interface state: the active budget, per-budget view settings including search text, and sidebar state. A fork that changes `app_env.rs` but keeps the Tauri identifier reads and overwrites the official app's interface state.

## Checklist

| What | Where | If left unchanged |
| --- | --- | --- |
| Data directory names | `desktop/src-tauri/src/app_env.rs`, `data_dir_name_for` | The fork opens and writes the official app's database, backups and MCP settings. |
| Identifiers per environment | `desktop/src-tauri/src/app_env.rs`, `app_identifier_for` | `app_get_info` reports the official identifier. |
| Bundle identifier | `desktop/src-tauri/tauri.conf.json` `identifier`; `desktop/src-tauri/tauri.dev.conf.json` `identifier`; `CFBundleIdentifier` in `desktop/scripts/codex-tauri.mjs` | The operating system treats the fork as the official app (same bundle ID), and the fork shares the official app's WebView storage: the active budget, view settings and search text. |
| Product name | `productName` in `desktop/src-tauri/tauri.conf.json` and `desktop/src-tauri/tauri.dev.conf.json`; `CFBundleName` and the `.app` path in `desktop/scripts/codex-tauri.mjs` | The installed app and its bundle are named FireBudget. |
| Window title | `app.windows[0].title` in `desktop/src-tauri/tauri.conf.json` | The window is titled FireBudget. |
| Page title | `<title>` in `desktop/index.html` | The web interface's document title stays FireBudget. |
| App icons | `bundle.icon` files in `desktop/src-tauri/icons/`; source artwork `desktop/src-tauri/app-icon.svg` | The fork shows the FireBudget icon in the Dock, Finder and installer. |
| In-app logo and name | `desktop/src/components/app/FireBudgetLogo.tsx`, `desktop/src/components/app/FireBudgetBrand.tsx`, and the fallback name in `desktop/src/components/layout/Sidebar.tsx` | The interface shows the FireBudget logo and name. |
| Update feed | `PROD_UPDATES_ENDPOINT` (and `DEV_UPDATES_ENDPOINT`) in `desktop/src-tauri/src/app_env.rs`; can be overridden by `FIREBUDGET_UPDATES_ENDPOINT` at build time, which a release build accepts only as an `https://` URL (debug builds also read it at run time) | The fork checks the official feed and tells its users about official FireBudget releases. |
| Trusted link host & path | `TRUSTED_LINK_HOST` and `TRUSTED_LINK_PATH_PREFIX` in `desktop/src-tauri/src/domain/updates.rs` | Update notices from your own feed lose their links, because only `https://github.com/jianjye/firebudget/releases/...` links are kept; the notice falls back to the official releases page. |
| Download page link | `DOWNLOAD_PAGE_URL` in `desktop/src/lib/externalLinks.ts`, used by `desktop/src/screens/BudgetsScreen.tsx` | The update notice sends the fork's users to the official GitHub Releases page. |
| Links the window may open | The `opener:allow-open-url` scope in `desktop/src-tauri/capabilities/default.json`: `https://github.com/jianjye/firebudget/releases/*` and the two MCP documentation pages (test in `desktop/src-tauri/src/lib.rs`) | Once you change the trusted link host/path or the download page link, their links fail with "Could not open link", because the window may open only the addresses listed there. |
| MCP client entry name | The setup snippets in `desktop/src/components/settings/AgentAccessCard.tsx` register the server as `firebudget` in Claude Code and Codex | Clashes with a user's existing `firebudget` entry for the official app. |
| MCP instructions and tool text | `desktop/src-tauri/src/mcp/instructions.md`; tool descriptions in `desktop/src-tauri/src/mcp/tools/mod.rs` (snapshot in `desktop/src-tauri/src/mcp/tools/snapshots/definitions.json`) | Agents are told they are using FireBudget. |
| MCP ports | `port_for` in `desktop/src-tauri/src/mcp/mod.rs` (37541 production, 37542 dev, 37543 Codex test) | Change them. With the same ports, the fork and the official app cannot both run agent access at once: the second one reports that the port is unavailable. |
| Bundle and package metadata | `name`, `description` and `authors` in `desktop/src-tauri/Cargo.toml`; `name` in `desktop/package.json` | Package metadata still names FireBudget. If you rename the Cargo or npm package, also update `debugBinaryPath` in `desktop/scripts/codex-tauri.mjs`, `builtBinary` in `desktop/scripts/e2e.mjs` and the `SKIPPED` prefix in `desktop/scripts/generate-npm-licenses.mjs`. |
| UI and error text | "FireBudget" in user-facing strings under `desktop/src/` and in messages anywhere under `desktop/src-tauri/src/` (search both for `FireBudget`, including `commands/app.rs` for the default backup name and `mcp/server.rs` for the timeout message) | The interface, errors and backup list refer to FireBudget. |
| Exported file names | The `firebudget_` prefixes for backups and exports in `desktop/src-tauri/src/domain/backup.rs` | Files the fork saves are named as FireBudget files. |
| Bundled notice headings | `desktop/src-tauri/about.hbs`, `desktop/scripts/generate-npm-licenses.mjs`, `desktop/src-tauri/resources/licenses/THIRD_PARTY_NOTICES.md` | The third-party notices say the libraries are used by FireBudget. |
| Codex test launcher | Executable name and process match in `desktop/scripts/codex-tauri.mjs` | A fork's test launcher can stop a running official Codex test instance. |

The MCP server does not advertise a FireBudget name of its own: `ServerConfig::new` in `desktop/src-tauri/src/mcp/server.rs` uses the `rmcp` library's default server info. The name agents see comes from the client entry and the instructions above.

You may keep the database file name `firebudget.db` and the backup extension `.firebudget-backup`; they are file formats, not branding, and changing the data directory is what keeps the data apart.

After changing these, update the tests that assert the old values, for example in `desktop/src-tauri/src/app_env.rs`, `desktop/src-tauri/src/db/mod.rs`, `desktop/src-tauri/src/domain/updates.rs` and `desktop/src-tauri/src/mcp/mod.rs` (ports), and regenerate the tool snapshot in `desktop/src-tauri/src/mcp/tools/snapshots/definitions.json`.

## Update feed (GitHub Releases API)

The update check queries the GitHub Releases `latest` endpoint (`https://api.github.com/repos/<owner>/<repo>/releases/latest`, no redirects followed, 256 KiB response cap) and reads:

- `tag_name`: strict `X.Y.Z` numeric SemVer with an optional leading `v` (for example `v1.0.1`).
- `draft` / `prerelease`: must both be `false`.
- `name`, `body`, `published_at`: optional display metadata.
- `html_url`: optional; kept only when it is `https://`, matches `TRUSTED_LINK_HOST` and `TRUSTED_LINK_PATH_PREFIX`, and uses the default port with no userinfo.

If your fork does not use GitHub Releases, point `PROD_UPDATES_ENDPOINT` at a compatible endpoint or remove/stub `check_for_updates` in `desktop/src-tauri/src/domain/updates.rs`.
