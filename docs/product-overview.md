# Product Overview

Status: Current reference
Last updated: 2026-12-29
Applies to: FireBudget product direction

FireBudget is a zero-based budgeting desktop app built around digital envelope budgeting. It is designed for people who want direct control over manual accounts, monthly category assignments, and transaction categorization without a recurring SaaS subscription.

FireBudget is a solo-developer product. Product, architecture, and tooling decisions should favor simple, maintainable workflows over enterprise patterns.

## Product Shape

- Primary product: Tauri desktop app in `desktop/`.
- License: GNU Affero General Public License version 3 only (`AGPL-3.0-only`, text in the root `LICENSE`, shown in App Settings). The FireBudget name and logo are not covered by it; see `docs/forking.md` for what a distributed fork must change.
- Access: free and open source; no account, sign-in, or license key required.
- The website (firebudget.org) is maintained separately from the desktop app source.

## Core Promise

FireBudget helps users answer:

- What money is available to assign?
- What jobs has the money been assigned to?
- What activity changed each category this month?
- What is still available after budgeted amounts and transactions?
- How do cash, credit, loans, and tracked assets fit into the same budget model?

The app should feel calm, dense, and scannable. Financial workflows should prioritize accuracy, auditability, and predictable behavior over decorative presentation.

## Current Functional Scope

Core product areas:

- Manual ledger setup with per-ledger currency and formatting settings.
- Manual accounts across `cash`, `credit`, `loan`, and `tracking` account types.
- Category groups and categories for envelope-style budgeting.
- Monthly budget assignment, activity, available balances, and rollover.
- Manual transaction entry, editing, deletion, bulk actions, and CSV import.
- Transfers with budget-impact rules based on source and destination account types.
- Running balances and budget summaries calculated by the Rust/domain layer.
- Basic reports for account balances, cash flow, and net worth.
- Local desktop storage with backup/export paths exposed through the app.

See [Financial domain rules](financial-domain-rules.md) for account, transfer, and budget-impact behavior.

## Network Activity

The desktop source makes one kind of outbound request on its own, the update check. Everything else that reaches the network is started by the user.

- Update check: by default an HTTPS GET of `https://api.github.com/repos/jianjye/firebudget/releases/latest`, with an 8-second timeout.
  - When: each time the budget list opens, which is the screen the app starts on, unless a result fetched in the last six hours is still held in memory. Results are kept in memory only and are dropped about five minutes after the budget list is left, so the next opening of the list after that, or after restarting or reloading the app, checks again. While the list stays open, a result older than six hours is refreshed when the network connection comes back. A failed check is not retried on its own; it is treated like any other result until the next of these occasions.
  - What is sent: no query parameters, body, cookies, identifiers, app version or budget data. The server sees only the `Host`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, and `User-Agent: FireBudget` headers and the connecting IP address. Redirects are not followed, and responses larger than 256 KiB are rejected. Proxies from the `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` environment variables are used; macOS system proxy settings are not.
  - Where: the address can be replaced with the `FIREBUDGET_UPDATES_ENDPOINT` environment variable at build time. Nothing in the app sets it. In the desktop source, a release build refuses to compile unless the replacement is an `https://` address, and ignores the variable at run time; development builds also read it at run time and accept any address.
  - What happens next: the version comparison happens on the device against the release's `tag_name`. When a newer stable version is listed, the app shows a notice whose link opens in the browser, and only `https://github.com/jianjye/firebudget/releases/...` links from the response are kept (falling back to `https://github.com/jianjye/firebudget/releases/latest`). The app itself downloads and installs nothing. The Codex test mode uses a fake update service and makes no request.
- Links the user clicks: the update notice's download link (the release link or `https://github.com/jianjye/firebudget/releases/latest`) and, on the Agent access (MCP) card in Settings, the Claude Code and Codex MCP documentation links. They open in the system browser; the app itself sends nothing. The opener permission in `desktop/src-tauri/capabilities/default.json` lets the window open only `https://github.com/jianjye/firebudget/releases/*` and those two documentation pages, and no files or folders.
- Local MCP server: off by default. When agent access is on, it listens on `127.0.0.1` only and accepts only requests with the access token, the exact local `Host` and no browser `Origin`. It makes no outbound requests, but tool results, which can include budget data, go to whatever agent the user connected, and that agent may send them to its model provider.
- There is no analytics, crash or error reporting, and fonts and other assets are bundled with the app.
- The interface runs under a Content Security Policy (`app.security.csp` in `desktop/src-tauri/tauri.conf.json`). Scripts load only from the app bundle, with no inline scripts or `eval`, and the page cannot fetch from, or load scripts, images or fonts from, any server: connections are limited to Tauri IPC. The policy does not govern navigation of the window itself, and the app does not yet block that separately.

This describes production builds. Development builds also load the interface from a local Vite server, without the Content Security Policy (Tauri applies it only to the bundled interface), and the test-only `e2e-webdriver` build opens a local WebDriver listener; release builds refuse to compile with that feature.

## Product Constraints

- Keep personal finance data local to the desktop app unless a feature explicitly requires external communication.
- Do not introduce production cloud dependencies for budget data without a deliberate product decision.
- Do not weaken local storage safety or update/build safeguards for test convenience.
- Prefer one clear workflow over multiple partially supported modes.
- Avoid business abstractions that are not needed for the current solo-developer product.
