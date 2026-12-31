# FireBudget

FireBudget is a zero-based budgeting app for the Mac. You give all of your money a job: assign what you have to categories, record what you spend, and carry what is left into next month. It is for people who want to keep their own books by hand, without a bank connection, an online account or a subscription. Your budget lives in a database on your own computer.

Website: <https://firebudget.org>

![FireBudget multi-month budget view showing three months side by side, with Available to Budget for each month and budgeted, outflow and balance columns per category](docs/images/budget.webp)

## What it does

- Monthly budgets with categories and category groups. Money left in a category, or overspent, rolls over into the next month.
- Cash, credit card, loan and tracking accounts, with transfers between them. Whether a transfer affects the budget depends on the two account types.
- Transaction entry, editing, bulk actions, clearing and reconciliation against a statement.
- Recurring transactions, with an optional end date.
- Estimated monthly interest for loan accounts, with effective-dated rates and statement matching.
- CSV import into an account, and migration from YNAB using its `Plan.csv` and `Register.csv` export files.
- Reports: cash flow, net worth and account history.
- Several budgets, each with its own currency, date format and number format.
- Full-data backups and restore, and export of a budget's data as CSV files.
- An optional local MCP server, off by default, that lets an AI agent such as Claude Code or Codex read your budget and change it, for example importing, editing, moving and deleting transactions, creating accounts and categories, assigning budget amounts, clearing and reconciling, renaming payees and undoing imports. What the agent reads can be sent to its model provider. See [docs/local-mcp.md](docs/local-mcp.md).

How budgets roll over and how transfers affect them is described in [docs/budgeting-concepts.md](docs/budgeting-concepts.md) and [docs/financial-domain-rules.md](docs/financial-domain-rules.md).

## Screenshots

These show the built-in sample budget, which contains made-up data.

![Transactions for a credit card account, grouped by month, with payee, category, memo, amounts, running balance and cleared status](docs/images/transactions.webp)

![Net worth report with a twelve-month chart of assets and liabilities and breakdowns of each by account](docs/images/net-worth-report.webp)

## Status

FireBudget is maintained by one developer on a best-effort basis. There is no guaranteed response time and no support obligation. Keep regular backups of your budget data.

The source in this repository can be ahead of the latest release.

## Install

Official builds are available from [GitHub Releases](https://github.com/jianjye/firebudget/releases/latest) (and <https://firebudget.org/download>). They run on Apple Silicon Macs only. There are no Intel, Windows or Linux builds.

The builds are not signed with an Apple Developer ID and not notarized by Apple, so macOS blocks the first launch with a warning that it cannot verify the app (or may say `"FireBudget.app" is damaged and can't be opened` due to the browser quarantine flag). To open it once you have decided to trust it:

- open System Settings > Privacy & Security, scroll down and click Open Anyway next to FireBudget; or
- if macOS shows *"is damaged and can't be opened"* instead of an Open Anyway option, clear the browser quarantine attribute once in Terminal:

```bash
xattr -cr /Applications/FireBudget.app
```

After the first launch it opens normally. Alternatively, you can [build FireBudget from source](#build-from-source) on your Mac to avoid this macOS warning altogether.

To update, download the newer build and replace the app; FireBudget shows a notice when one is available but installs nothing itself. To remove it, delete the app. Your budgets, backups, exports and MCP settings/token stay in the data folder described under Privacy until you delete that folder; App Settings lists the exact paths. Deleting the folder leaves a few small items behind: interface preferences, budget and account ids, and the search text last typed in each transaction list, in the app's WebKit storage; and, if you turned on agent access, the token copy in your agent's configuration and, if you ran the setup command, in your shell history. Rotate the token in App Settings before removing the app to revoke it.

## Privacy

FireBudget keeps your budgets in a local SQLite database. On macOS it is in `~/Library/Application Support/FireBudget/`, together with its backups. There is no account, no analytics and no crash reporting. On its own, the app makes one kind of outbound request: an update check that queries GitHub Releases for `jianjye/firebudget`, sending no identifiers, app version or budget data; it shows a notice when a newer version exists and installs nothing. If you turn on agent access, what the agent reads goes to the agent and can be sent on to its model provider. The full list of what the app sends, and when, is in [Network Activity](docs/product-overview.md#network-activity).

## Build from source

Prerequisites:

- A Mac with Apple Silicon. Other platforms are not built or tested by the project.
- Node.js 24 (the version in [`.nvmrc`](.nvmrc)) and npm.
- Rust, stable toolchain, installed with [rustup](https://rustup.rs). The crate uses the 2021 edition and does not declare a minimum Rust version; it is developed with Rust 1.94.
- Xcode Command Line Tools: `xcode-select --install`.

Get the code and install dependencies:

```bash
git clone https://github.com/jianjye/firebudget.git
cd firebudget/app
npm ci
```

Run the app in development mode:

```bash
npm run dev:tauri
```

Development builds keep their data in `~/Library/Application Support/FireBudget Dev/`, apart from the official app's data. To get a budget with realistic made-up data, click **New Sample Budget** on the budget list, or run:

```bash
npm run seed:sample
```

The seed command adds a budget named "FireBudget Sample" to the development database. Run `npm run seed:sample -- --help` for its options.

Run the checks (typecheck, unit tests, frontend build, Rust tests and `cargo check`):

```bash
npm run check
```

The real-app end-to-end suite (`npm run test:e2e`) is described in [docs/e2e-testing.md](docs/e2e-testing.md).

### Local release build

```bash
npm run tauri:build
```

The app and installer are written under `app/src-tauri/target/release/bundle/`. A release build refuses to compile with development or test settings.

The app bundles third-party license notices from `app/src-tauri/resources/licenses/`. They are committed, so a release build from an unchanged checkout needs nothing more. When dependencies change, regenerate them before the release build:

```bash
npm run licenses:generate
```

This needs `cargo-about` for the Rust crates (`cargo install cargo-about --locked --features cli --version 0.9.2`, the version the committed notices were generated with; the `cli` feature is what builds the `cargo-about` binary) and the npm dependencies installed by `npm ci` for the npm packages (it uses the `license-checker-rseidelsohn` dev dependency). It fails if a dependency uses a license outside the accepted list in `app/src-tauri/about.toml`.

A release build uses the same data directory and identifiers as the official app. If the official app has been, or will be, used on the same Mac, your build opens that real budget, and a modified build can change it. Read [docs/forking.md](docs/forking.md) before running a modified release build, and before distributing one.

## Project layout

```text
app/                     The desktop app
  src/                   React and TypeScript interface
  src-tauri/             Tauri shell and Rust backend
    src/commands/        Commands the interface calls
    src/domain/          Budget, account, transaction and import rules
    src/db/              SQLite connection, migrations and repositories
    src/mcp/             Local MCP server for AI agents
  e2e/                   Real-app end-to-end tests
  scripts/               Development, build and test launchers
docs/                    Reference documentation
  images/                Screenshots used in this README
```

## Documentation

Start with [docs/README.md](docs/README.md), which lists the reference documents. The most useful ones for a newcomer are [docs/product-overview.md](docs/product-overview.md), [docs/budgeting-concepts.md](docs/budgeting-concepts.md) and [docs/financial-domain-rules.md](docs/financial-domain-rules.md).

## Contributing

FireBudget welcomes bug reports and feature requests as issues and discussions. It does not accept pull requests; [CONTRIBUTING.md](CONTRIBUTING.md) explains why and how to report a problem.

## Security

Please report vulnerabilities privately, not in a public issue; see [SECURITY.md](SECURITY.md).

## Author

Built by Jian Jye. Open to senior/staff engineering roles and select consulting — reach out at <firebudget@fastmail.com>.

## License

The code is licensed under the GNU Affero General Public License, version 3 only (AGPL-3.0-only). See [LICENSE](LICENSE).

The FireBudget name and logo are not covered by that license. If you distribute a modified version, use your own name, icon and application identifier so users can tell it apart from official builds and it does not collide with FireBudget's data directory; [docs/forking.md](docs/forking.md) lists every place to change.

Copyright (C) 2025-2027 Jian Jye
