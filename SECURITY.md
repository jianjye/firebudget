# Security Policy

## Supported versions

Only the latest release receives security fixes. Fixes ship in a new release; older versions are not patched. The source in this repository can be ahead of the latest release: if a finding affects the latest release but is already fixed in this source, say so in your report; the fix ships in the next release.

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: open this repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue or discussion for a vulnerability, and do not post details anywhere public before a fix is released.

Please include:

- the FireBudget version (shown under Version in App Settings) or the commit you tested;
- your macOS version and your Mac's chip;
- what an attacker could do, and what they would need first (for example local access, a crafted file, or a connected AI agent);
- the steps to reproduce, with any files needed, built from made-up data.

Never include real financial data: no real transactions, statements, CSV exports, backups or database files. The app's **New Sample Budget** button creates a budget with made-up data you can use.

## What to expect

FireBudget is maintained by one developer on a best-effort basis. Reports are read and handled as time allows, without a guaranteed response time. There is no bug bounty.

Disclosure is coordinated: please give the maintainer a reasonable time to release a fix before you publish anything. If you would like to be credited in the release notes or advisory, say so in your report and give the name to use.

## Scope notes

These facts about the app may help you judge a finding. The full descriptions are in [docs/product-overview.md](docs/product-overview.md#network-activity) and [docs/local-mcp.md](docs/local-mcp.md#privacy-and-security).

- Budget data is kept on the device, in a local SQLite database in the app's data directory. There is no FireBudget account or server-side copy. It leaves the device only through what the user does: exports, backups they copy, or an AI agent they connect.
- The app makes one kind of outbound request on its own: an HTTPS update check that sends no identifiers, app version or budget data. When a newer version is listed, the app shows a notice with a link; it downloads and installs nothing itself.
- The local MCP server for AI agents is off by default. When the user turns it on, it listens on `127.0.0.1` only, requires a bearer token, requires the exact local `Host` header and rejects requests that carry an `Origin` header.
- An agent the user connects can change the budget, for example: import, edit, move, delete, clear and reconcile transactions, create accounts and categories, assign budget amounts and rename payees. Previews, acknowledgement flags and the instructions given to the agent are guidance to the agent, not approval that FireBudget enforces. Whatever the tools return is sent to the agent's model provider.
- Official builds are not signed with an Apple Developer ID and not notarized.
- Development and test configurations (development builds, the Codex test mode, the `e2e-webdriver` feature) are not what ships. Release builds ignore the run-time development and test settings and refuse to compile with a development or test environment or service mode, a non-HTTPS update address, or the `e2e-webdriver` feature.

## Known limitations

These are already documented and are not treated as new vulnerabilities, although reports that show a concrete impact beyond them are welcome.

- Prompt injection: text in a budget or an imported statement, such as a payee name or memo, can be written to steer a connected agent. The agent is told to treat such text as data, but FireBudget cannot enforce that.
- The local MCP server's loopback binding and token protect against other users and against web pages, not against malware running as the same macOS user, which can read the token from the agent's configuration or read the database directly.
- The interface runs under a Content Security Policy, but that policy does not govern navigation of the app window, and the app does not yet block navigation separately.
- The update check follows up to 10 redirects, to any host and over plain HTTP.
