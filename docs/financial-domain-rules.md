# Financial Domain Rules

Status: Current reference
Last updated: 2026-10-13
Applies to: `desktop/` desktop app

This document is the domain contract for FireBudget account types, transfer behavior, budget impact, and transfer display rules. Update it in the same commit as any code change that alters those behaviors.

## Automated Loan Interest

Loan accounts may opt into the monthly opening-balance Actual/365 estimate
described in [Automated loan interest](loan-interest.md). Generated interest is
a loan-side balance adjustment with `budget_impact = false`; the normal loan
payment transfer remains the budget-impacting transaction. Payment dates are
preserved, but a payment during a month (including a payment on the 9th)
affects the next month's opening balance under this model.

Rates are effective-dated and a mid-month change splits the month's calendar
days using the same opening balance. The current-month amount is a projection;
completed months are materialized on frontend lifecycle activity. Generated
rows are owned by the loan-interest engine and are read-only. Historical
recalculation skips reconciled or statement-checkpointed periods. Use a
month-end statement checkpoint to correct occasional estimate drift.

## Built-In Categories

Every ledger has four built-in categories in its "Account Activity" group, identified by a stable
`categories.system_key` (`SystemCategory` in `desktop/src-tauri/src/types/system_category.rs`):

| Key | Name | Used for |
| --- | --- | --- |
| `inflow` | Available to Budget | Money that becomes available to budget, including budget-account starting balances |
| `transfer` | Transfer | Account-to-account transfers (hidden from category pickers) |
| `asset_adjustment` | Asset Adjustment | Tracking and loan starting balances; not budget-impacting |
| `loan_interest_fees` | Loan Interest & Fees | Generated loan interest and statement adjustments |

Always look these up by key, never by name. Names are user-facing labels: renaming one means
changing `SystemCategory::name()` and adding a rename migration, with no lookup changes. The
frontend mirrors the keys in `desktop/src/lib/systemCategories.ts`.

## Account Types

FireBudget account types are exactly:

- `cash`
- `credit`
- `loan`
- `tracking`

Validate against this set and use account type for business logic, not display only.

### Cash Accounts

- Purpose: primary spending and income accounts such as checking, savings, and money market accounts.
- Budget impact: regular income and expense transactions affect budget calculations.
- Starting balance: uses inflow semantics and affects available-to-budget.
- Transfer behavior: regular transfers to other budget accounts are pure movement; transfers to loans or tracking accounts may affect the budget.

### Credit Accounts

- Purpose: credit cards, lines of credit, and other borrowed-money accounts.
- Budget impact: regular spending and payments affect budget calculations.
- Starting balance: uses inflow semantics and affects available-to-budget.
- Transfer behavior: can make loan payments directly.

### Loan Accounts

- Purpose: mortgages, car loans, student loans, and personal loans.
- Budget impact: only loan payments, loan draws, and loan-to-loan transfers affect the budget through transfer categories.
- Starting balance: uses asset adjustment semantics and does not affect available-to-budget.
- Transfer category: requires `transfer_category_id` during account creation. Do not allow this relationship to drift silently.

### Tracking Accounts

- Purpose: asset tracking outside the operating budget, such as investments, property values, and collectibles.
- Budget impact: ordinary non-transfer tracking transactions do not affect budget calculations.
- Starting balance: uses asset adjustment semantics and does not affect available-to-budget.
- Transfer category: requires `transfer_category_id` during account creation. Do not allow this relationship to drift silently.

### Starting Balance Lock

The account type alone decides a Starting Balance's semantics, so for every
account type the `Starting Balance` row keeps the payee, category, and account
it was created with. Only its date, amount, and memo are editable. Single
edits reject changes to the locked fields, bulk edits skip the row, and it
cannot be converted to a transfer or made recurring. If a balance should not
count toward the budget, use a `tracking` account instead of recategorizing.

The row is identified as a non-transfer transaction whose payee is exactly
`Starting Balance` (`is_starting_balance` in `domain/transactions.rs`).

A new account's `Starting Balance` is dated today in the user's local time zone
(`timestamps::today_local`), the same day the UI gives new rows. MCP
`create_account` may pass an earlier `opening_date` instead. Never derive a
transaction date from the UTC `now_iso()` timestamp: near midnight it is a day
off, and at month ends it lands the balance in the wrong budget month.

## Budget Impact Rules

Transactions that affect the budget:

- Regular income and expense transactions in `cash` and `credit` accounts.
- `loan_payment`: any account to `loan`, using the loan transfer category.
- `loan_draw`: `loan` to any account, using the loan transfer category.
- `loan_to_loan`: `loan` to `loan`, using each loan account's transfer category.
- `tracking_deposit`: any account to `tracking`, using the tracking transfer category.
- `tracking_withdrawal`: `tracking` to any account, using the tracking transfer category.
- `tracking_to_tracking`: `tracking` to `tracking`, using each tracking account's transfer category.

Transactions that do not affect the budget:

- `regular_transfer`: pure movement between `cash` and `credit` accounts.
- Ordinary non-transfer transactions in `tracking` accounts.

Budget changes and transaction changes can cascade into future months. Avoid recursive month-by-month UI logic; use domain and repository aggregation.

Money should be handled in integer cents or existing money utilities, not floating point.

## Transfer Behavior

Transfer types are derived from source and destination account types. Do not manually force a transfer type in UI logic when domain code can derive it.

Transfers are paired transactions. Preserve:

- `transfer_pair_id`
- transfer type consistency
- opposite account references
- category locking
- both sides of the transfer when editing or deleting

Prevent category deletion when the category is used as a loan or tracking transfer category.

## Transfer Matrix

| From -> To | Transfer type | Budget impact | Category used |
| --- | --- | --- | --- |
| `cash` -> `cash` | `regular_transfer` | No | Transfer system category |
| `cash` -> `credit` | `regular_transfer` | No | Transfer system category |
| `credit` -> `cash` | `regular_transfer` | No | Transfer system category |
| `credit` -> `credit` | `regular_transfer` | No | Transfer system category |
| `cash` or `credit` -> `loan` | `loan_payment` | Yes, budget account side | Loan transfer category |
| `loan` -> `cash` or `credit` | `loan_draw` | Yes, destination side | Loan transfer category |
| `loan` -> `loan` | `loan_to_loan` | Yes, both sides | Respective loan transfer categories |
| `cash` or `credit` -> `tracking` | `tracking_deposit` | Yes, budget account side | Tracking transfer category |
| `tracking` -> `cash` or `credit` | `tracking_withdrawal` | Yes, tracking side | Tracking transfer category |
| `tracking` -> `loan` | `loan_payment` | Yes, tracking side | Loan transfer category |
| `loan` -> `tracking` | `loan_draw` | Yes, destination side | Loan transfer category |
| `tracking` -> `tracking` | `tracking_to_tracking` | Yes, both sides | Respective tracking transfer categories |

For loan and tracking transfers, the paired row carrying the loan or tracking transfer category records the budget impact. Loan draws therefore apply budget impact to the destination row, while loan payments and tracking withdrawals apply it to the source row.

## Transfer Display Rules

- Regular transfers display as `Transfer: [Account Name]`.
- Payments into loans display as `Payment: [Loan Name]`.
- Draws out of loans display as `Draw: [Account Name]`.
- Tracking deposits display as `Deposit: [Tracking Account]`.
- Tracking withdrawals display as `Withdrawal: [Account Name]`.
- Transfer transaction category fields show transfer metadata with muted or locked styling.
- Regular transaction category fields remain editable category selectors.

## Permanent Account Deletion

Closing is the non-destructive way to retire an account. Permanent deletion removes the account and its owned financial history through an explicit account-domain operation.

Permanent deletion must:

- delete every transaction recorded in the account;
- delete every additional transaction belonging to a transfer pair touched by the account;
- delete active and stopped recurring rules that use the account as source or destination;
- preserve the account's loan or tracking transfer category;
- preserve import and YNAB-import attempt records;
- recalculate surviving account running balances from their earliest deleted transaction date;
- recalculate affected budget categories from their earliest deleted budget-impacting month; and
- run atomically so any validation, foreign-key, storage, or recalculation failure restores the complete pre-delete state.

Transfer-pair closure uses `(ledger_id, transfer_pair_id)`. This prevents an identical malformed pair ID in another ledger from selecting unrelated rows while still allowing a malformed cross-ledger `transfer_account_id` reference to be removed.

Do not implement permanent account deletion with account-level `ON DELETE CASCADE` or a loop of public transaction-deletion calls. The account domain must capture recalculation boundaries before dependency deletion, propagate every recalculation failure, and delete the account row last.

## Statement Import (MCP)

`import_transactions` (see [Local MCP](local-mcp.md)) lives in `domain/statement_import.rs` and follows these rules.

- Regular rows match an existing row in the same account with the same amount within +/-3 calendar days. Generated loan-interest rows and Starting Balance rows are never candidates. Each existing row can satisfy at most one incoming row (one-use candidates, processed in input order), so identical same-day purchases are each created.
- One candidate gives `matched`; none gives `created`; several give `created` with a `possible_duplicate` warning naming every candidate.
- Transfer rows only match existing transfers to the same target account (same amount, +/-3 days) on the source side; an existing such transfer is always `matched`. Regular rows are never source-side matches for a transfer row. Look-alike regular rows in the source account add a `possible_duplicate` warning (on a matched row too) instead of matching.
- Counterpart linking: otherwise, exactly one unreconciled, non-transfer row in the target account with the negated amount within +/-3 days is converted into the paired transfer (`transfer_linked`) using the existing convert-to-transfer logic. The counterpart keeps its date, memo, and cleared state. Reconciled counterparts are never linked. With no counterpart, a new pair is created (`transfer_created`); several counterparts also create a new pair with a warning.
- Warnings must be acknowledged on commit (`acknowledge_warnings: true`); otherwise the commit returns `warnings_unacknowledged` and writes nothing. Dry runs always report warnings.
- Reconcile-to-statement compares the statement closing balance with the account's total cleared balance (all cleared rows, including previously reconciled ones). It locks cleared, unreconciled, non-generated rows only when the two are equal, and otherwise returns `balance_mismatch` and locks nothing.

## Transaction Edits (MCP)

`edit_transactions` applies 1-200 partial edits as one SQLite transaction using the desktop's shared transaction updater. Supported fields are memo, payee, category, date, integer-minor-unit amount, and account. Transfer conversion, deletion, and cleared/reconciled-state changes are not supported. An omitted field is preserved; an empty memo clears its text; an explicit null category removes a regular transaction's category.

- Preview (`dry_run: true`, required explicitly) runs the same validations and recalculations as commit, then rolls back. It returns before/after values for changed transactions and any reconciliation warnings. It emits no events and takes no backup.
- Commit rejects a changed reconciled transaction or a reconciled transfer counterpart unless `allow_reconciled: true` is supplied. Agents must first show the preview/warnings and get the user's explicit agreement. The server cannot verify that agreement occurred.
- An override preserves reconciliation and cleared flags. Financial changes can invalidate statement balances and historical budgets; the preview identifies them as financial warnings.
- Transfers mirror amount, date, and memo to the counterpart. Check both sides' ledger, generated-interest provenance, account status, and reconciliation status; reject batches addressing both sides of one pair or repeating a transaction ID.
- Account moves (`account_id`) apply only to regular rows and go through the shared updater, which refuses transfers ("delete and recreate") and the Starting Balance's account. The target must be an open account in the same ledger. Budget impact is recomputed from the new account's type, so a move to or from a `loan` or `tracking` account takes the row off or onto the budget. Both accounts' running balances and the old and new budget months are recalculated. A move is a financial change for reconciliation warnings, and a committed move emits a full refresh.
- Starting Balance payee/category/account restrictions, generated loan-row protection, and closed-account protection remain in effect even with an override. Assigned categories must be visible, belong to the ledger, and be assignable (only `inflow` among built-ins).
- A valid commit that changes anything takes a mandatory pre-edit backup. A backup failure stops the edit. Validation failures, previews, and no-op batches take no backup; mutation or recalculation failures roll back the whole batch.
- Financial recalculations stay in the domain layer. Committed edits emit transaction updates for changed rows plus running-balance and budget invalidations where applicable.

## Transaction Deletes and Account Creation (MCP)

- `delete_transactions` deletes 1-200 rows in one SQLite transaction. Deleting either side of a transfer deletes both sides. Starting Balance rows, generated loan rows, and rows on closed accounts on either side of a transfer reject the whole batch, as do duplicate, foreign and unknown IDs and inconsistent transfer pairs. A reconciled row or reconciled counterpart is a warning in preview and refuses a commit without `allow_reconciled`. Preview runs the real deletion and rolls back, reporting each account's balance before and after. A commit takes a mandatory pre-delete backup, then recalculates running balances from each account's earliest deleted date and budgets for every deleted budget-impacting row. Entered recurring rows keep the app's behaviour: the occurrence stays recorded and the schedule does not re-enter it. A later `revert_import` skips the deleted rows with a warning.
- `create_account` uses `accounts::create_account_in_tx`, the same validation and Starting Balance path as the app's `create_account`, so Starting Balance semantics follow the account type rules above, and `loan`/`tracking` still require a visible user `transfer_category_id`. The only difference is an optional `opening_date` for the Starting Balance row (default today, never in the future, from `today_local`); a backdated row recalculates any budget rows of its month. Preview creates and rolls back. Names are unique per ledger, ignoring case, among open and closed accounts. Creation changes no existing rows, so it takes no backup.

## Clearing and Reconciliation Previews (MCP)

`set_cleared` and `reconcile` require an explicit `dry_run` boolean. Previews perform reads only, preserve timestamps, emit no UI events, and take no backup. Commit repeats validation under the same SQLite transaction as its mutations; an earlier preview does not bypass current validation.

- Clearing previews return before/after cleared states only for changed rows. No-op rows retain timestamps. Missing, foreign-ledger, reconciled, and generated loan rows reject the whole batch in either mode. Transfer counterparts are cleared independently.
- Reconciliation uses the total cleared balance, including previously locked rows. Generated loan interest is never cleared, so it is not part of that balance. It selects only cleared, unreconciled, non-generated rows, ordered by date, creation time, and ID. A mismatched preview reports the difference successfully with no proposed locks; a mismatched commit returns `balance_mismatch` and writes nothing.
- Reconciliation commits lock all currently eligible rows on a match, with no statement-date cutoff. MCP does not provide an undo-reconciliation tool. Preview is informational and does not authorize a later commit.

## Recurring End Dates

- A recurring rule has an optional `end_date`, the last date an occurrence may fall on (inclusive). Occurrence generation (due sweep, catch-up after reopening an account, saving a due rule, Enter transaction) never creates an occurrence dated after it, and projections (the app's recurring list and `list_scheduled`) list nothing after it. A date between occurrences ends on the earlier one.
- A rule whose `next_date` is past its `end_date` has ended: it is not due, Enter transaction refuses it, and it stays listed (as Ended) so its end date can still be changed or cleared, or the rule stopped. Clearing or moving the end date later lets generation resume from `next_date`.
- Setting, shortening or clearing an end date changes only the rule. Entered rows are never edited or deleted, so balances and budgets do not change; only upcoming (unentered) dates appear or disappear. In the editor the end date must be on or after the schedule's first date. The MCP `set_recurring_end_date` tool accepts any date, previews the upcoming dates removed or brought back, and takes no backup because `end_date_before` restores it exactly.
- Every occurrence uses the rule's amount. A final occurrence that differs (such as a loan's rounding leftover) is corrected on the entered row.

## Budget Assignment, Payee Renames and Import Revert (MCP)

- `set_budget_amounts` writes ordinary category-month budget rows through the same upsert and `recalculate_from` cascade as a manual budget edit, for 1-500 `(month, category)` rows spanning at most 36 months, in one SQLite transaction. Each changed category is recalculated once, from its earliest changed month. Built-in, hidden, foreign categories and a repeated `(month, category)` reject the whole batch. Preview runs the whole batch and rolls back, so before/after available and Available to Budget for every month from the earliest to the latest in the batch are the combined result, from the domain month summary, never a UI or agent calculation. Commits take no backup, matching manual budget edits.
- `get_budget_range` reads the same domain month summary as `get_budget_month` for up to 36 months (6 by default).
- `get_spending_summary` sums budget-impacting transactions in non-built-in categories, the same rows as the month summary's Activity, so transfer budget impact follows the transfer matrix above.
- `rename_payee` changes only the payee text of regular rows. Transfers, Starting Balance, generated loan rows and closed-account rows are skipped. Renaming reconciled rows needs `allow_reconciled`, as in edits; the lock is preserved and no amount, date or category changes.
- `revert_import` uses the `statement_import_journal` written by each committed MCP statement import (created, matched, or linked row, whether the import tagged or cleared a matched row, the original row a link replaced, and snapshots of the rows as the import left them). A revert deletes created rows and created transfer pairs, deletes linked transfers and re-inserts the replaced regular row with its original id and state, and removes the import's tag and import-set cleared flag from matched rows. It is all-or-nothing and refuses if any row it would delete or restore was edited (any field other than cleared state and running balance; account renames rewriting transfer payees do not count), reconciled, replaced by or referenced in a later unreverted import's journal, or if a matched row the import cleared is now reconciled, a row to delete or restore is on a closed account, or a row to restore has lost its category or recurring schedule. A created row that no longer exists and that no later import replaced (deleted, or converted in the app, which gives it a new id) is skipped with an `already_removed` warning; when both sides of a linked transfer are gone, the replaced row is not restored, because the user removed what it had become. Running balances and budgets are recalculated from the earliest affected dates. It is the preferred MCP path to undo an import (`delete_transactions` deletes rows individually); imports without a journal cannot be reverted, and permanent account deletion removes the journal of every import that touched the account, because the journal holds row copies.
