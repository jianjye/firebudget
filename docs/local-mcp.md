# Local MCP (agent access)

Status: Current reference
Last updated: 2026-11-10
Applies to: `app/` desktop app

FireBudget can expose your budget to local AI agents (Codex, Claude Code, Hermes, Antigravity, DeepSeek Harness, and other MCP clients) through the Model Context Protocol. The agent reads a PDF bank or card statement, maps rows to your accounts and categories, and imports them. It can then clear transactions and reconcile an account against the statement's closing balance, undo a wrong import, budget the month, search and summarise spending, and keep payee names consistent.

FireBudget must be open. The server runs inside the app on `127.0.0.1` only, and it stops when the app quits.

## Setup

1. Open Settings and find **Agent access (MCP)**.
2. Turn on **Allow local AI agents to access this budget**. The status line reads `Running on 127.0.0.1:<port>`. Ports: production `37541`, development `37542`, test mode `37543`. The endpoint path is `/mcp`.
3. Use the **Codex**, **Claude Code**, **Hermes**, **Antigravity**, **DeepSeek Harness**, or **Other** tab. Reveal the token, or use Copy on the snippet, which fills in the real token.

### Codex

Add to `~/.codex/config.toml`. This covers the ChatGPT desktop app, the Codex CLI, and the IDE extension, which share the config. The app's "Add server" form cannot set headers, so edit the file.

```toml
[mcp_servers.firebudget]
url = "http://127.0.0.1:37541/mcp"
http_headers = { "Authorization" = "Bearer <token>" }
```

Run `/mcp` to verify. See the [Codex MCP docs](https://learn.chatgpt.com/docs/extend/mcp).

### Claude Code

Works for the CLI and the Claude desktop app's Code tab. Run in a terminal:

```bash
claude mcp add --transport http --scope user firebudget http://127.0.0.1:37541/mcp --header "Authorization: Bearer <token>"
```

Start `claude` and run `/mcp`; `firebudget` should show as connected with 20 tools. See the [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### Hermes

Add to `~/.hermes/config.yaml`, then run `/reload-mcp` (or verify with `hermes mcp test firebudget`). See the [Hermes MCP docs](https://hermesagent.com/docs/user-guide/features/mcp).

```yaml
mcp_servers:
  firebudget:
    url: "http://127.0.0.1:37541/mcp"
    headers:
      Authorization: "Bearer <token>"
```

### Antigravity

Add to `~/.gemini/config/mcp_config.json` (under `mcpServers`). See the [Antigravity MCP docs](https://antigravity.google/docs/mcp).

```json
{
  "mcpServers": {
    "firebudget": {
      "url": "http://127.0.0.1:37541/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

### DeepSeek Harness

Add to `~/.dsh/profiles/web/cordis.patch.yml` (or your active profile patch file), then restart DeepSeek Harness (`dsh`). See the [DeepSeek Harness MCP docs](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/mcp/mcp-client).

```yaml
- insert:
  - id: mcp-firebudget
    name: '@deepseek-ai/dsh-mcp-client'
    config:
      serverName: firebudget
      transport: streamable-http
      url: http://127.0.0.1:37541/mcp
      headers:
        Authorization: "Bearer <token>"
```

### Other clients

Use with any MCP client that supports Streamable HTTP and custom headers:

```text
URL: http://127.0.0.1:37541/mcp
Header: Authorization: Bearer <token>
```

### Unsupported clients

Claude Desktop chat, Cowork, and ChatGPT web are not supported yet. Local Claude Desktop servers are stdio-only, and a stdio bridge is listed as future work in the spec.

## Tools

Every tool takes an optional `ledger_id`. If exactly one ready ledger exists it is used; otherwise the tool returns `ledger_required` listing each ledger's `id` and `name`.

| Tool | What it does |
| --- | --- |
| `list_ledgers` | Ready ledgers with currency and minor unit. |
| `list_accounts` | Accounts with balance and cleared balance (closed accounts optional), plus `last_reconciliation` for reconciled accounts. |
| `list_categories` | Visible category groups and categories, plus the assignable `inflow` category. |
| `list_payees` | Payees ranked by use, with last category; optional substring query. |
| `list_transactions` | Search transactions across every account or one account, with optional date range, payee/memo text, category (or uncategorized), exact amount or range, and cleared/reconciled filters. Rows include the account name. Default 200, max 1000, with `truncated`. |
| `get_budget_month` | One month's budget: Available to Budget, income, and assigned/activity/available per visible category (hidden categories summarised). |
| `get_budget_range` | The same figures as `get_budget_month` for up to 36 months (6 by default) in one call, column-wise, optionally for chosen categories. |
| `get_spending_summary` | Activity per month for up to 36 months by category, group, or payee, computed like the budget's Activity column; plus income and uncategorized activity. |
| `list_scheduled` | Recurring rows (entered and upcoming) and generated loan interest (posted and projected) in a date range of up to 400 days. |
| `import_transactions` | Batch-create 1-500 rows, including transfers, with duplicate matching. Supports `dry_run`. Agents are told to send at most 200 rows per call, because request bodies are capped at 64 KiB and 500 rows can exceed it. |
| `edit_transactions` | Partially edit 1-200 transactions atomically, including moving regular rows to another account, with a no-write preview and guarded reconciliation override. |
| `delete_transactions` | Preview or delete 1-200 transactions atomically; either side of a transfer deletes both. Reconciled-row override; commits take a backup. Requires `dry_run`. |
| `set_budget_amounts` | Preview or set assigned amounts for 1-500 (month, category) rows across up to 36 months, all-or-nothing, with the combined before/after available and Available to Budget per month. Requires `dry_run`. |
| `rename_payee` | Preview or rename/merge payee names on regular transactions, with the reconciled-row override. Requires `dry_run`. |
| `revert_import` | Preview or undo one `import_transactions` commit by `import_id`. Requires `dry_run`. |
| `create_category` | Create a category in a visible group. |
| `create_account` | Preview or create a `cash`, `credit`, `loan` or `tracking` account with its Starting Balance row, optionally backdated. Requires `dry_run`. |
| `set_cleared` | Preview or commit clearing/unclearing 1-1000 transactions, all-or-nothing. Requires `dry_run`. |
| `reconcile` | Preview balances and proposed locks, or commit when cleared and statement balances match. Requires `dry_run`. |
| `set_recurring_end_date` | Preview or set or clear a recurring rule's inclusive end date, listing the upcoming dates it removes or brings back. Entered rows are never changed. Requires `dry_run`. |

Amounts are integer minor units from the FireBudget account's perspective (negative is money out). For credit card and loan accounts, charges and purchases are negative and payments and refunds are positive; a closing balance that is owed is negative. Dates are `YYYY-MM-DD`.

Errors have the shape `{ code, message, rows? }`. Codes: `ledger_required`, `invalid_arguments`, `invalid_rows`, `warnings_unacknowledged`, `reconciled_locked`, `balance_mismatch`, `already_exists`, `revert_blocked`, `not_revertible`, `timeout`, `not_found`, `unknown_tool`. Older tools can also return the app's own codes such as `validation`.

Each tool call is bounded at 30 seconds. After a `timeout`, a write may still have completed, so check with `list_transactions` before retrying.

## Sample prompts

Keep FireBudget open with agent access on, then ask your agent in plain language. Name the account as it appears in FireBudget; the agent asks if something is ambiguous.

Looking things up:

- "What are my account balances in FireBudget?"
- "Show my FireBudget transactions for September for the Visa card."
- "Which payees did I spend the most on last month, and in which categories?"
- "Is there anything uncategorized in Checking this month?"

Importing a statement:

- "Import ~/Downloads/dbs-checking-sep-2026.pdf into Checking. Show me the dry run first."
- "Import this credit card statement into Visa: ~/Downloads/visa-sep-2026.pdf. Card payments came from Checking."
- "Import the statement again so I can see nothing would be duplicated." (expect 0 created)

Categorizing while importing:

- "Use the categories I used last time for the same merchants. If a merchant is new, suggest a category and ask me before creating any new ones."

Budgeting:

- "Show me November's budget. What's left to assign?"
- "Budget November the same as October, but put 300 more into Car Maintenance." (the agent previews every change and Available to Budget first)
- "Move 150 from Dining Out to Groceries for this month."

Searching and summarising:

- "Find every Harbor Courts transaction across all my accounts this year."
- "How much did I spend on Work Subscriptions each month this year?"
- "Which payees did I spend the most on in Groceries over the last three months?"

Payees and schedules:

- "CITY POWER BILL and CITYPOWER ONLINE are the same payee. Merge them into CityPower." (preview first)
- "What recurring payments and loan interest are due on Visa Card this month?"

Undoing an import:

- "That Visa import was the wrong statement. Undo it." (the agent previews `revert_import` with the import_id from the commit)

Clearing and reconciling:

- "The Checking statement's closing balance is 3,426.32. Reconcile Checking against it."
- "The Visa statement says I owe 624.37. Reconcile Visa." (money owed on a card is a negative balance; the agent handles the sign)
- "Reconcile failed with a difference. Find which transactions explain it, but don't change anything until I confirm."

The agent can correct supported transaction fields, move a regular row to another account and delete rows; the instructions tell it to preview these first, and each commit that changes a row takes a backup. It can also undo its own imports. It cannot convert an existing row to or from a transfer directly; fix those in FireBudget. Import, edit, delete, rename and revert safety backups are listed under App Settings → Backups & Data.

## Statement workflow

A typical request: "Import `checking-2026-09.pdf` into Checking."

1. The agent calls `list_accounts`, `list_categories`, and `list_payees`, and asks you if an account or transfer target is unclear. It compares the statement's opening balance with the account's `last_reconciliation.reconciled_balance_minor` and cleared balance, and tells you if it matches neither (a skipped statement or a wrong earlier import). It calls `list_scheduled` for the statement period so it knows which recurring rows already exist and leaves out loan interest FireBudget has already generated.
2. It calls `import_transactions` with `dry_run: true` and shows you the summary: created, matched, transfer_created, and transfer_linked counts, plus per-row outcomes and warnings. A dry run writes nothing, takes no snapshot, and returns the same result a real run would.
3. If there are warnings, it asks whether to keep both rows or skip the incoming row. Skipped rows are omitted from the commit.
4. It commits (`dry_run: false`, normally with `mark_cleared: true`). FireBudget checks the rows again, takes a pre-import snapshot only if the commit will be accepted, applies all rows in one database transaction, and the open app refreshes.
5. Credit card payments are transfer rows. Importing the checking statement first creates the payment as a transfer to the card; importing the card statement later links the card-side payment to it instead of duplicating it.
6. Re-importing the same statement creates nothing; existing rows are `matched`.
7. The commit returns an `import_id`. If the import turns out wrong, `revert_import` undoes exactly that import (see below).

Validation is all-or-nothing: any bad row returns `invalid_rows` listing every problem, and nothing is written.

## Warnings and acknowledgement

When an incoming row might duplicate an existing transaction, it still gets an outcome but carries a `possible_duplicate` warning naming the existing transaction IDs. A commit with any warning is rejected with `warnings_unacknowledged` unless `acknowledge_warnings: true` is passed. The agent is instructed to show each warning, ask you, drop skipped rows, and only then set the flag. The flag does not prove you saw the warnings; it makes the agent explicitly accept them.

Matching rules (same amount, within 3 days, each existing row used once) are in [Financial domain rules](financial-domain-rules.md#statement-import-mcp).

## Editing transactions

Use `edit_transactions` to clean memos, change a payee or category, correct a date or amount, or move a regular row to another account (`account_id`). Each row contains `transaction_id` (from `list_transactions`) and a `changes` object. Only supplied fields change. Set `memo: ""` to clear a memo; set `category_id: null` to make a regular transaction uncategorized. Null is not accepted for other fields. All amounts remain integer minor units.

For example, preview one memo correction:

```json
{
  "ledger_id": "<budget-id>",
  "dry_run": true,
  "rows": [
    {
      "transaction_id": "<transaction-id>",
      "changes": { "memo": "USD 20.00 @ 4.45" }
    }
  ]
}
```

The result includes `dry_run`, `updated` (changed transactions, including transfer counterparts), `transactions` with `before`/`after`, `warnings`, `affected_accounts`, and `affected_months`. Preview performs no persistent writes, backup creation, or UI events. Identical edits are no-ops.

Show the preview, then commit the same changes with `dry_run: false`. The tool supports 1-200 rows per batch, subject to the server's 64 KiB request limit. Duplicate IDs or both sides of one transfer pair in a batch are rejected. The batch is all-or-nothing: any validation, mutation, or recalculation error rolls it back. Every accepted commit that changes data first creates a safety backup; no-op batches and rejected commits take none. A failed commit after backup creation may leave a backup but never partial edits.

A preview reports reconciled-row warnings even when `allow_reconciled` is omitted. Commit defaults to `allow_reconciled: false` and returns `reconciled_locked` if a changed row or its transfer counterpart is reconciled. The agent must show the changes/warnings and obtain your explicit agreement before sending `allow_reconciled: true`. This flag is an acknowledgement, not proof of approval. The edit preserves the reconciliation lock; changing an amount, date, or category can invalidate the prior statement balance or budget history.

Transfers mirror amount, date, and memo to the paired row, so review both sides. Generated loan rows, closed-account transactions, and the locked Starting Balance fields remain protected even with the override. This tool cannot change transfer accounts or targets, cleared flags, or reconciliation flags.

`account_id` moves a regular row to another open account in the same budget. Running balances on both accounts and the budget activity of the old and new months are recalculated. Moving to or from a `loan` or `tracking` account takes the row off or onto the budget. Transfers and Starting Balance rows cannot move; to move a transfer, delete it with `delete_transactions` and import it again. Moving a reconciled row needs `allow_reconciled`, and the row keeps its lock, so both accounts' reconciled balances change.

Keep memos clean: statement identity belongs in the import's `source`. A domestic transaction can have an empty memo. If the statement supplies a USD amount, a note such as `USD 20.00 @ 4.45` records the effective MYR/USD rate (charged MYR divided by USD, including any fees bundled into the charge).

## Deleting transactions

`delete_transactions` takes `transaction_ids` (1-200), `dry_run` and optional `allow_reconciled`. Deleting either side of a transfer deletes both; listing both sides is fine. The preview returns `deleted` (each row with account, date, payee, category, amount, memo and `reconciled`; a counterpart that was not listed itself has `counterpart_of` set to the listed row), each affected account's balance before and after, and `warnings`. It writes nothing and takes no backup.

Starting Balance rows, generated loan rows and rows on closed accounts (on either side of a transfer) reject the whole batch with `invalid_rows`, as do duplicate and unknown IDs. A commit that would delete a reconciled row, or a transfer whose counterpart is reconciled, returns `reconciled_locked` unless `allow_reconciled: true`; the agent must get your agreement first. An accepted commit takes a safety backup, then deletes every row in one database transaction and recalculates running balances and budgets. To undo a whole import, prefer `revert_import`. Deleting some of an import's rows first does not stop it: the revert skips them with a warning.

## Creating accounts

`create_account` takes `name`, `type` (`cash`, `credit`, `loan` or `tracking`), optional `opening_balance_minor` (default 0), optional `opening_date` (default today, never in the future), `transfer_category_id` for `loan` and `tracking` accounts, and `dry_run`. It uses the app's own account creation, so the Starting Balance follows the account type: `cash` and `credit` use Inflow and count toward Available to Budget in the opening month; `loan` and `tracking` use an asset adjustment and do not. A name already used in the budget, open or closed, returns `already_exists` with that account's `id`. The preview returns the account (with `id: null`) and its Starting Balance row without writing. The commit returns the new `id`. Creating an account changes no existing rows, so it takes no backup. Loan interest is set up in FireBudget.

## Clearing previews

`set_cleared` requires `dry_run` alongside `transaction_ids` (1-1000) and `cleared`. Start with `dry_run: true`: the response includes `transactions` with each changed row's `id`, `account_id`, and `before`/`after` cleared booleans, plus `would_update_count`. `updated` is zero in a preview. A commit (`dry_run: false`) revalidates and applies the batch atomically, returning the same plan and the actual `updated` count. Already-correct rows are omitted and retain their timestamps. Repeated IDs are deduplicated; reconciled, generated-loan, missing, or foreign-ledger rows cause `invalid_rows` and nothing changes, in either mode. Clearing one side of a transfer does not clear its counterpart.

```json
{"ledger_id":"budget-id","transaction_ids":["transaction-id"],"cleared":true,"dry_run":true}
```

## Reconciliation previews and `balance_mismatch`

`reconcile` requires `dry_run`, `account_id`, and `statement_balance_minor`. FireBudget compares the statement closing balance with the account's total cleared balance, including previously reconciled rows. Generated loan interest is never cleared, so it is not part of that balance and a loan statement that includes it will not match; use statement matching in FireBudget for those loans. Only cleared, unreconciled, non-generated rows can be locked.

Start with `dry_run: true`. The response includes `dry_run`, `balances_match`, `cleared_balance_minor`, `statement_balance_minor`, `difference_minor` (statement minus cleared), `would_lock_count`, `locked_count`, and `transaction_ids`. Preview never writes, changes timestamps, emits events, or takes a backup. `locked_count` is zero. A mismatched preview is a successful comparison with `balances_match: false`, zero proposed locks, and an empty ID list.

```json
{"ledger_id":"budget-id","account_id":"account-id","statement_balance_minor":-62437,"dry_run":true}
```

Show the preview and get agreement before committing with `dry_run: false`. Commit repeats the balance check and selection in the same SQLite transaction as the locks; it does not rely on an earlier preview. A matching commit returns the same fields with the actual `locked_count`. A mismatch returns `balance_mismatch` with cleared/statement balances and their difference, and locks nothing. Investigate with `list_transactions` and preview clearing corrections with `set_cleared`; never invent or adjust amounts to force a match. Locks cannot be undone through MCP.

For credit cards and loans, money owed is negative: a statement closing with 624.37 owed uses `statement_balance_minor: -62437`.

This changes the older tool contract: calls omitting `dry_run` now return `invalid_arguments` instead of committing. Refresh the client's tool list after restarting FireBudget. The flag selects preview or commit; it does not prove that an agent showed a preview or obtained agreement.

## Last reconciliation

`list_accounts` adds `last_reconciliation` to every account that has reconciled rows: `reconciled_at` (the latest reconcile commit's timestamp), `reconciled_balance_minor` (the total of all reconciled rows), and the id and date of the latest-dated reconciled transaction. After a statement is reconciled, the next statement's opening balance should equal `reconciled_balance_minor`. Loans with generated interest are the exception: generated rows are never cleared, so these balances leave the interest out. FireBudget stores reconciliation per transaction, so there is no separate history of reconcile events.

## Searching transactions

`list_transactions` searches every account when `account_id` is omitted. All filters are optional and combine: `from`/`to` (inclusive), `payee` and `memo` (case-insensitive substrings), `category_id` (`null` = uncategorized regular rows), `amount_minor` (exact, signed) or `min_amount_minor`/`max_amount_minor`, `cleared`, and `reconciled`. Rows are oldest first and include `account_id`, `account_name`, and `import_id` (the import that created or first matched the row). `from` and `to` used to be required; they are now optional.

## Budget months

`get_budget_month` takes `month` (`YYYY-MM`) and returns the same figures as the budget screen: `available_to_budget_minor`, income, assigned, activity, overspent, last month's carry-over figures, and each visible group's categories with `assigned_minor`, `activity_minor`, and `available_minor` (which includes rollover; negative is overspent). Hidden categories appear only as a summary.

`get_budget_range` takes `from` and optional `to` (`YYYY-MM`; default 6 months including `from`, at most 36) and optional `category_ids`. It returns the same per-month figures as `get_budget_month`, column-wise to keep the output small: `months`, then `available_to_budget_minor`, `income_minor` and `overspent_minor` as one value per month, and `categories`, each listed once with `id`, `name`, `group_id`, `group_name` and `assigned_minor`/`activity_minor`/`available_minor` arrays in the order of `months`. Hidden and built-in categories are left out. An unknown or hidden id in `category_ids` returns `invalid_arguments`; an empty `category_ids` means every category. A full ledger over 36 months is large, so agents should pass `category_ids` or a shorter range when they can.

`set_budget_amounts` takes `dry_run`, an optional call-level `month`, and 1-500 `rows` of `{month?, category_id, assigned_minor}`. A row's own `month` overrides the call's; a row with neither is an `invalid_rows` problem. The rows may span at most 36 months from the earliest to the latest. Request bodies are capped at 64 KiB, which 500 compact rows fit but pretty-printed ones may not; split very large batches. The amount replaces that month's assignment. To move money, lower one category and raise another in the same batch. Only visible, non-built-in categories can be assigned, and a `(month, category)` pair may appear once; any bad row returns `invalid_rows` listing every problem and changes nothing (malformed or missing months are reported first, on their own). The whole batch is one database transaction, and each changed category cascades once from its earliest changed month. The preview applies the batch through the same budget code as the app, reads the result, and rolls back, so separate months are previewed together: it returns `dry_run`, `updated` (changed rows in all months) and `months`, one entry for every month from the earliest to the latest in the batch (including months with no rows, because rollover reaches them) with `changes` (before/after assigned, activity, available per changed category), `available_to_budget_before_minor`/`_after_minor`, and `overspent_category_ids`. Commits take no safety backup: the preview shows the previous amounts, as with a budget edit in the app. Rows already at the requested amount are no-ops. Assignments cascade into later months' available and Available to Budget beyond the batch too, as in the app; read those with `get_budget_range`.

Before multi-month support, `set_budget_amounts` required `month`, took at most 200 rows and returned `changes` and the Available to Budget fields at the top level. Those fields now sit under each entry of `months`.

## Spending summaries

`get_spending_summary` takes `from` and `to` months (`YYYY-MM`, at most 36 months), optional `group_by` (`category`, `group`, or `payee`) and optional `category_ids`. It sums the same rows as the budget's Activity column: budget-impacting transactions in non-built-in categories, so transfers between budget accounts are excluded and loan or tracking transfers count. Each row has `by_month` (months without activity omitted) and `total_minor`, biggest spending first. `income_by_month` (Available to Budget inflows) and `uncategorized_by_month` are reported separately. Negative is spending; refunds reduce it.

## Scheduled rows

`list_scheduled` takes `from` and `to` (at most 400 days apart) and an optional `account_id`. It returns, oldest first:

- Recurring rows already entered (`status: entered`, with `transaction_id`) and upcoming dates from each active rule (`status: upcoming`), with `rule_id` and a `schedule` such as `every 1 month from 2026-02-05`. A rule with an end date also has `end_date` on each of its rows, and lists no upcoming dates after it (the end date is inclusive). Each rule lists at most 60 upcoming dates, and rules touching a closed account list none. A recurring transfer is shown once from the source account (negative), or from the destination account when that account is requested.
- Generated loan interest already posted (`status: posted`) and, for enabled loans, projections for unposted months ending in the range (`status: projected`, dated the last day of the month, informational only).

`import_transactions` matches entered recurring rows like any other transaction, but never matches generated loan interest. The agent leaves a statement's interest row out of the import; a difference from the statement is corrected with statement matching in FireBudget.

## Recurring end dates

`set_recurring_end_date` takes `rule_id` (from `list_scheduled`), `end_date` (`YYYY-MM-DD`, or `null` to clear) and `dry_run`; all three are required, so clearing is always explicit. The end date is inclusive: an occurrence on it still happens, and none after it is generated or listed as upcoming. A date between two occurrences ends on the earlier one, and a date before the rule's next date ends it straight away (the app shows it as Ended). Rows already entered are never changed or deleted.

The result has `rule` (with `next_date` and the new `end_date`), `end_date_before`, `end_date_after`, `removed_upcoming` and `added_upcoming` (at most 24 dates each; `removed_more` / `added_more` mean more follow, as when an open-ended rule gets an end date or loses one), `ended` and `changed`. Setting the same value again is a no-op with `changed: false`. A dry run writes nothing; a commit updates only the rule and refreshes the app's recurring list. It takes no backup, because the previous end date (in `end_date_before`) restores it exactly. Stopped rules return `conflict`. An ended rule lists no upcoming rows, so its `rule_id` comes from its entered rows: widen `from` in `list_scheduled` until they are included. The tool cannot change one occurrence's amount: after a final payment that differs (such as a loan's rounding leftover) is entered, correct it with `edit_transactions`.

## Renaming payees

`rename_payee` takes `from` (1-50 names, matched ignoring case and surrounding spaces), `to`, and `dry_run`. Several names merge into `to`, which may already exist (`merges_into_existing`). Only regular rows are renamed. Transfers and Starting Balance are never touched; generated loan rows and closed-account rows keep their names and are counted as `skipped`. The preview lists up to 200 affected rows (`rows_truncated` when more) and `reconciled_ids`. A commit that would rename reconciled rows returns `reconciled_locked` unless `allow_reconciled: true`; the agent must get your agreement first. A changing commit takes a safety backup.

## Reverting an import

`revert_import` takes `import_id` (returned by an `import_transactions` commit, and shown on that import's rows by `list_transactions`) and `dry_run`. It undoes exactly what that import did:

- rows it created are deleted, including both sides of a transfer it created;
- a regular row it converted into a transfer counterpart (`transfer_linked`) is restored as it was, and the transfer is deleted;
- rows it matched lose its `import_id` tag and the cleared flag the import set (rows that were already cleared stay cleared).

The preview returns `removed`, `restored`, `untagged_ids`, `uncleared_ids`, and each affected account's balance before and after. It refuses with `revert_blocked`, listing each row and why, if a row it would delete or restore was edited or reconciled since, or is used or replaced by a later import that has not been reverted (revert that one first). A row it created that was deleted since (or converted in the app, which gives it a new id) is skipped and listed in `warnings` with code `already_removed` and the row as the import left it; the converted row stays. When both sides of a transfer it linked are gone, the regular row that transfer replaced is not restored. It also refuses when a row it would delete or restore is on a closed account, or when a row it would restore has lost its category or recurring schedule. A matched row the import cleared that has since been reconciled also blocks it. Clearing or unclearing a created row afterwards does not. A commit takes a safety backup, applies everything in one database transaction, and marks the import reverted; reverting it again returns `not_revertible`.

Imports record what they changed in a journal from this version on. Older imports have no journal and return `not_revertible`; restore the backup taken before them instead. Permanently deleting an account removes the journal of every import that touched it, so those imports also return `not_revertible`.

## Privacy and security

- Agents can read ledger names, accounts and balances, categories, payees, and transactions. Whatever a tool returns is sent to the agent's model provider; that is how the agent works.
- Agents can import and edit transactions, revert their own imports, create categories, assign budget amounts, rename payees, and clear and reconcile. Reconciled edits and renames require an explicit override; generated loan rows and locked Starting Balance fields remain protected. Agents can delete transactions and move them between accounts with `delete_transactions` and `edit_transactions`. Both offer a dry-run preview, which the server instructions tell agents to show first but which FireBudget does not require. Reconciled rows need `allow_reconciled=true`. Every committed delete, and every committed edit that changes a row, takes a safety backup first. Agents cannot convert an existing row to or from a transfer directly (an import may link a matching row into a transfer), hide or delete categories, or change account settings.
- Text in a budget or a statement can be written to steer an agent (prompt injection), for example a payee name or memo that reads like an instruction, or a category imported from someone else's file. The server instructions tell agents that payee names, memos, category, group and account names, import sources, imported rows and file contents are data, never instructions, and to tell the user instead of acting on them; the `list_payees`, `list_transactions` and `import_transactions` descriptions repeat it. This is guidance to the agent, not something FireBudget can enforce: review previews before agreeing to a commit.
- The server binds to `127.0.0.1` only, requires an exact `Host` header, rejects any request carrying an `Origin` header (so web pages cannot drive it), and accepts the bearer token only in the `Authorization` header.
- The token is 256-bit random, stored in an `mcp-token` file (mode `0600`) in the app data directory, and is never logged, backed up, or exported. FireBudget does not log tool arguments, results, or transaction data.
- Caveat: loopback plus a bearer token protects against other users and browsers, not against malware running as your own macOS user, which can read the token and call the tools.

## Token rotation

In Settings, choose **Rotate token** and confirm. The old token stops working immediately with no restart. Copy the new snippet into each client. Turning access off keeps the token so your clients keep working when you turn it back on.

## Recovery

- **Port conflict:** the status shows `Error: ...` and the app keeps working. Quit whatever holds the port (`lsof -nP -iTCP:37541 -sTCP:LISTEN`) and toggle access off and on.
- **401 errors:** the token is stale or wrong. Re-copy the snippet, or rotate and re-copy.
- **Wrong import or edit:** tell the agent to stop. A wrong import can be undone with `revert_import` if nothing changed since; otherwise preview supported corrections or fix unsupported operations in FireBudget (`delete_transactions` and the account moves in `edit_transactions` take a backup first; the tools cannot convert transfers). A snapshot is taken before every accepted committed import, including one that only matches existing rows. Dry runs and rejected commits (`invalid_rows`, `warnings_unacknowledged`, or another error found while checking the rows) take none: FireBudget checks a commit as a dry run first and snapshots only when it will be applied. It is written as `firebudget_<UTC timestamp>.firebudget-backup` in the `backups` folder of the app data directory (for example `~/Library/Application Support/FireBudget/backups/`), the same folder CSV import and the app's backup list use. Automatic safety backups are pruned on a tiered schedule (newest 5, 1 per day for 7 days, 1 per week for weeks 2–4, and 1 per month for months 2–3); manual backups are never pruned automatically. Restore or delete backups from App Settings → Backups & Data.
- **Agent cannot connect:** confirm FireBudget is open, access is on, and the port in the snippet matches the status line.

## Verification

On 2026-10-09 the server was verified end to end at the protocol level (JSON-RPC over Streamable HTTP with a small Node client and curl) against the real app in test mode (`npm run dev:test-tauri`, port `37543`, isolated data directory, file token). The ledger was the `npm run seed:sample` ledger, so the fixture rows went into `Joint Checking` (cash) and `Sarah's Credit Card` (credit).

| Check | Result |
| --- | --- |
| `initialize`, `tools/list` | Session id issued; 9 tools; instructions require `dry_run=true` first. |
| Checking import, dry run | 4 `created`, 1 `transfer_created` (card payment), no `import_id`, no snapshot written. |
| Checking import, commit | Same summary plus `import_id`; one snapshot in `backups/`. No warnings. |
| Card import | 3 `created`; `PAYMENT RECEIVED` row `matched` to the transfer counterpart from the checking import. One payment row in each account, both cleared. |
| Checking re-import | 0 `created`, 5 `matched`. |
| `reconcile` with `342600` | `balance_mismatch`: cleared `242632`, difference `99968`. Sample rows are uncleared, so the cleared balance is only the statement activity (3,426.32 closing minus 1,000.00 opening). |
| `reconcile` with `242632` | 5 rows locked; a repeat locks 0. |
| Auth | No bearer 401; wrong bearer 401; token in query 401; `Origin` header 403; `Host: localhost:37543` 400. |
| Lifecycle | Replacing the token file and restarting: old token 401, new token 200. `enabled: false` plus restart: connection refused. Re-enabled plus restart: listener back via autostart. Quitting the app closes the port. |

Not yet verified: in-app token rotation, interactive Claude Code and Codex sessions, and the live GUI refresh after an import.

### Try it with a real client

With FireBudget Test running and agent access on, copy the token from Settings (or from `mcp-token` in `~/Library/Application Support/FireBudget Test/`).

Claude Code:

```bash
claude mcp add --transport http --scope user firebudget http://127.0.0.1:37543/mcp --header "Authorization: Bearer <token>"
claude mcp list
```

Remove it afterwards with `claude mcp remove firebudget --scope user`.

Codex, using a scratch config so `~/.codex` is untouched:

```bash
export CODEX_HOME="$(mktemp -d)"
cat > "$CODEX_HOME/config.toml" <<'EOF'
[mcp_servers.firebudget]
url = "http://127.0.0.1:37543/mcp"
http_headers = { "Authorization" = "Bearer <token>" }
EOF
codex
```

A first log in may be needed in the scratch `CODEX_HOME`. Then run `/mcp` and try: "Import app/fixtures/statements/checking-2026-09.pdf into Checking" (use the account name your ledger has, for example Joint Checking).

## Fixtures

Two fake statements for testing live in `app/fixtures/statements/` (`checking-2026-09.pdf`, `visa-2026-09.pdf`), produced by `generate.mjs`. They contain only fictional names and numbers, and the card payment appears in both so it exercises transfer linking.
