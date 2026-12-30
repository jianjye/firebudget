# Desktop end-to-end tests

Real-app e2e tests drive the actual Tauri app (Rust backend, SQLite, real IPC, WKWebView) through WebDriver. They complement the vitest and Rust suites; they don't replace them.

## Running

```bash
cd desktop
npm run test:e2e                    # build, start Vite, run every spec
npm run test:e2e -- --skip-build    # reuse the last e2e build
npm run typecheck:e2e
```

The app runs in the background: its window is fully transparent, lets clicks fall through, stays out of the Dock and app switcher, and never takes focus, so you can keep working while the suite runs. Set `FIREBUDGET_E2E_SHOW_WINDOW=1` to watch it instead (useful when writing a spec). Failure screenshots still capture the page either way.

Set `FIREBUDGET_E2E_KEEP_DATA=1` to keep the run's data directories for inspection. Failed tests save a screenshot to `desktop/e2e/.failures/` (gitignored). Ports 1420 (Vite) and 4445 (WebDriver) must be free; stop any `dev:tauri`/`dev:codex-tauri` session first.

The first build compiles into `desktop/src-tauri/target/e2e` (a separate target dir, so it doesn't disturb `dev:codex-tauri`). Later runs only rebuild what changed.

## How it works

- **Driver:** WebdriverIO with `@wdio/tauri-service` and its embedded driver, the Rust crate `tauri-plugin-wdio-webdriver`. The plugin runs a W3C WebDriver server inside the app on `127.0.0.1:4445`. Apple ships no WebDriver for WKWebView and `tauri-driver` doesn't support macOS, so the driver has to live inside the app.
- **Test-only build:** the plugin is an optional dependency behind the `e2e-webdriver` Cargo feature.
  - Release builds refuse to compile with the feature (`compile_error!`), so it can't reach a production `tauri build`.
  - A debug build with the feature panics at startup unless `FIREBUDGET_SERVICE_MODE=codex-test`, before it opens any data directory. `scripts/e2e.mjs` sets that variable at build time too, and `app_env` reads it at compile time, so the e2e binary is always Codex Test.
- **Background window:** with the `e2e-webdriver` feature, `lib.rs` opens the window unfocused, switches the app to the macOS accessory activation policy, and sets the window's alpha to 0 and ignores cursor events. WebDriver input is synthesized inside the page. Separately, and whether or not the window is shown, the e2e build turns off WKWebView's window occlusion detection (WebKit's private `_setWindowOcclusionDetectionEnabled:`); otherwise a window that is covered or on another Space counts as hidden, and WebKit pauses its timers and animations mid-step. Failures record `visibilityState` next to the screenshot in `e2e/.failures/` to spot that case. Moving the window off-screen doesn't work: macOS clamps windows back onto a display, and with several displays a strip stays visible.
- **Codex Test identity:** `scripts/e2e.mjs` runs Vite and the app with the same Codex Test env as `dev:codex-tauri`. Updates use the fake service and the MCP token lives in its isolated data directory.
- **Per-spec isolation:** `scripts/e2e.mjs` creates one temp root per run (`FIREBUDGET_E2E_RUN_DIR`). In embedded mode the tauri service launches the app once per run, so `e2e/wdio.conf.ts` restarts it for every spec file: its `onWorkerStart` hook (config hooks run before service hooks) stops the app, creates `<run root>/<spec>-XXXX`, and sets `FIREBUDGET_TEST_DATA_DIR` and `FIREBUDGET_TEST_FILE_PICKS` on the launcher process. The service's own `onWorkerStart` then finds the WebDriver server down and relaunches the app with that env. If that setup fails (a missing fixture, an app that won't stop), the spec gets an empty data dir and an empty queue, and a Mocha root hook (`e2e/setup-guard.ts`) fails it with the setup error instead of running on the previous spec's data. The worker's `before` hook clears `localStorage`, reloads, and checks no active budget survived; if that fails, the same guard fails the spec (WDIO only logs errors thrown from its own hooks). The app honors both variables only in Codex Test mode, which release builds of the desktop source never enter.
- **No Content Security Policy:** the debug build loads the interface from Vite, and Tauri applies `app.security.csp` only to the interface bundled into a build with the `tauri/custom-protocol` feature (what `tauri build` produces). Specs therefore run without the production policy.
- **Browser storage:** the binary is copied to `firebudget-e2e`, so its WKWebView storage stays apart from `dev:tauri`. That storage outlives data dirs, which is why the `before` hook clears it; otherwise the persisted active budget and month would leak between specs.
- **File dialogs:** WebDriver can't drive the native open panel. In Codex Test mode, `nativeApi.pickFile` asks the Rust `FilePickerService` (`domain/native_services.rs`) for a queued path first, handing out `FIREBUDGET_TEST_FILE_PICKS` (a `:`-separated list) in order; once the queue is empty, the real dialog shows. A spec declares its own queue in a header line, paths relative to `desktop/`:

  ```ts
  // @e2e-file-picks fixtures/ynab/Plan.tsv fixtures/ynab/Register.tsv
  ```

  Screens and components stay unaware of it.

## Layout

- `desktop/scripts/e2e.mjs`: build, Vite, temp run root, cleanup.
- `desktop/e2e/wdio.conf.ts`: WDIO config, per-spec data dir and picker queue, failure screenshots.
- `desktop/e2e/helpers.ts`: shared steps and selectors (budgets, accounts, register cells, budget grid).
- `desktop/e2e/specs/*.e2e.ts`: one journey per spec, each asserting final money values by exact text:

| Spec | Journey | Asserts |
| --- | --- | --- |
| `template-budget` | Template budget, cash account with a starting balance, categorized outflow, assignment this month | running balances, account and sidebar balance, Ready to Assign, category budgeted/outflows/Available |
| `transfer` | Cash account pays a credit card (`regular_transfer`) | both registers' `Transfer:` rows and running balances, both balances; Ready to Assign and month outflows unchanged (pure movement) |
| `csv-import` | CSV import into a DD/MM/YYYY budget via the picker queue (`fixtures/csv/dmy-statement.csv`, fictional) | day-first dates, date-ordered running balances, account balance |
| `reconcile` | Clear two rows, reconcile | Cleared/Uncleared/Balance header, reconcile dialog cleared balance and count, locked vs open rows |
| `edit-delete` | Edit, then delete, last month's transactions | running balances after each change, last month's and this month's Groceries Available (cascade), Ready to Assign |
| `budget-cascade` | Assign Groceries in three consecutive months, then raise the middle month's assignment | the earlier month's Available and Ready to Assign stay put; the changed month, this month and an unassigned next month move by exactly the difference, in both "1 Month" and "3 Months" views |
| `backup-restore` | Full data backup, later change, restore | balances and rows return to the backed-up state after the app reloads |
| `ynab-import` | DMY budget from the YNAB TSV fixtures | sidebar balances |
| `reports` | Cash account with an HTML-like name, one inflow and one outflow, then hover the Cash Flow and Account History charts | both tooltips appear; the Account History tooltip shows the name as literal text, with no injected element and an unchanged document title |

## Writing specs

- Select by visible text, labels, ids and `aria-label`s that users and assistive tech also rely on. Don't add test-only attributes or test-mode branches to components.
- One journey per spec, proving UI → IPC command → domain → DB → UI. Edge-case matrices belong in the Rust domain tests and vitest, not here.
- Dates: the app uses the machine's clock. Build dates relative to `new Date()` (see `edit-delete`) or use fixed past dates in fixtures.
- Amount inputs are controlled and group thousands as you type. `clearValue()` can race them and leave old digits, so `helpers.ts` erases with Backspace and checks the value stuck.
- Radix dropdown menus open on pointerdown, which WebDriver clicks don't send here; focus the trigger and press `ArrowDown` (see `backup-restore`). Radix selects open on click.
- Without the optional `@wdio/tauri-plugin` IPC bridge, the service's automatic window-focus probe times out (5s) before every find and click. `wdio.conf.ts` pins the session to the single window in `before()`, which turns that probe off. Keep it unless the app gains windows and adopts the bridge.
- Assert exact rendered text for money (`'Checking$4,325.95'`), not substrings.
