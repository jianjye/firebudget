# docs/

Evergreen reference documentation. Use this folder to answer "how does this work now?"

## Conventions

- Keep docs current with the code they describe. If code behavior changes, update the relevant `docs/*.md` file in the same commit.
- Prefer flat, stable filenames over deep folder trees.
- Write for onboarding and future maintenance, not for one-off planning.
- Do not store implementation scratchpads here; keep short-lived planning in the active task or create a dedicated planning area only when the repo needs one again.
- Do not store durable decision history here unless the decision changes current reference behavior.

## Current Reference Docs

- [Local MCP agent access](local-mcp.md): user-facing setup for Claude Code and Codex, tools, statement workflow, guarded batch edits, account moves, deletes and reconciliation overrides, account creation, clearing/reconciliation previews, budget months and assignments, transaction search, spending summaries, scheduled rows, recurring end dates, payee renames, import revert, warnings, privacy, token rotation, and recovery.
- [Product overview](product-overview.md): product shape, promise, scope, constraints, and what the desktop source sends over the network.
- [Budgeting concepts](budgeting-concepts.md): category budgets, monthly values, rollover, and cascading behavior.
- [Financial domain rules](financial-domain-rules.md): account types, transfer behavior, paired-row budget impact, guarded MCP edits, deletes and account creation, clearing/reconciliation previews, MCP budget assignment, payee renames and import revert, recurring end dates, permanent account deletion, transfer display rules, and built-in category keys.
- [Automated loan interest](loan-interest.md): monthly opening-balance Actual/365 estimates, immutable activation boundaries, effective-dated rates, lifecycle materialization, refresh boundaries, and statement matching.
- [Forking](forking.md): the places a distributed fork must change (name, icon, application identifier, update feed) and what collides with the official app if each is left unchanged, especially the data directory.
- [Desktop end-to-end tests](e2e-testing.md): running the WebdriverIO real-app suite, the test-only `e2e-webdriver` feature and its production guards, per-spec data dirs and file-picker queues, the background window, and the spec list.
- [UI guidelines](ui-guidelines.md): desktop UI language, Tailwind palette rules, table-density exceptions, and visual validation.
- [Recurring transactions specification](recurring-transactions-flow.html): proposed UI, generation lifecycle, transfer-safe data model, settled v1 decisions, edge cases, and implementation checklist.

## Historical Design Specs

- [Local MCP v1 specification](202610081717-mcp-v1-spec.md): original v1 design for in-app MCP access (later extended with v2 write tools).
- [Account deletion implementation specification](202608061857-account-deletion-spec.md): reviewed minimum-v1 scope, paired-transfer ownership, atomic recurring cleanup, financial recalculation, UI contract, and implementation surface.
- [YNAB import starter categories implementation plan](202608041749-ynab-import-starter-categories-plan.md): lean state model, implementation boundaries, and proportional validation for safe YNAB migrations.
