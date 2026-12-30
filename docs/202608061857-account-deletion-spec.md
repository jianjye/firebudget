# Account Deletion Implementation Specification

Status: Implemented and reviewed
Created: 2026-08-06
Last updated: 2026-08-08
Applies to: `desktop/` account management, transactions, transfers, recurring schedules, budgets, and reports

## Goal

Let a user permanently delete an account and all financial history owned by that account through one explicit destructive workflow.

Deleting an account removes its transactions, both sides of its transfers, and recurring schedules that use it. Closing remains the normal choice when the user wants to preserve history.

## Adopted Product Decisions

- Deletion is permanent and does not require moving transactions elsewhere.
- Deletion is available for open and closed accounts.
- Every transaction recorded in the selected account is deleted.
- When a deleted transaction belongs to a transfer, every row in that transfer pair is deleted, including rows in other accounts.
- Active and stopped recurring schedules that use the account as source or destination are deleted.
- Surviving account balances and affected budgets are recalculated before commit.
- The account's loan or tracking transfer category is retained.
- Import and YNAB-import attempt records are retained.
- Closing and reopening remain available as the history-preserving alternative.
- V1 has no typed-name confirmation, automatic backup, undo, or transaction-move workflow.

## Minimum V1 Scope

V1 adds exactly:

1. one account-menu action;
2. one current-impact query;
3. one confirmation-dialog layout;
4. one atomic account-deletion domain operation;
5. the cache and navigation updates required to show the committed result.

V1 does not add a schema migration, database cascade, new index, new service layer, background job, generic deletion abstraction, or account-deleted Tauri event.

## User Experience Contract

### Entry Point

Add `Delete permanently` to the account overflow menu. Separate it visually from `Edit` and `Close`/`Reopen`, and use destructive styling.

The action is available for open and closed accounts. The user does not need to close an account before deleting it.

### Current Impact Preview

Opening the dialog loads a current impact preview. It is informative rather than authoritative: the deletion command resolves the deletion set again inside its SQLite transaction.

Always show the same three non-overlapping counts, including zero values:

| Impact | Definition |
| --- | --- |
| Transactions in this account | Rows in the deletion set whose `account_id` is the selected account. |
| Matching transfer transactions in other accounts | Additional rows in the deletion set whose `account_id` is not the selected account. |
| Recurring schedules | Distinct active or stopped rules whose source or destination is the selected account. |

A newly created account currently includes a zero-value starting-balance transaction, so it normally reports one transaction. V1 does not add opening-balance provenance or a special empty-account state.

### Confirmation Dialog

Use one layout for every account, modeled after the existing category-deletion dialog.

Title:

> Permanently delete "Account Name"?

Body:

> This permanently deletes the account and all of its transactions. Matching transfer transactions in other accounts and recurring schedules using this account will also be deleted. Balances and budgets will update to reflect what remains. This cannot be undone.

The dialog contains:

- the three-row impact summary;
- `Cancel`;
- a red `Delete account` action.

Do not initially focus the destructive action. While preview data is loading or unavailable, keep `Delete account` disabled. While deletion is pending, label it `Deleting...` and prevent duplicate submission.

On success:

- close the dialog;
- show `"Account Name" was permanently deleted.`;
- refresh affected product data;
- navigate to `All Accounts` only when the deleted account is currently open.

On failure, keep the dialog open and show the backend reason. Preview failure offers Retry and Cancel. Deletion failure allows another attempt and Cancel. A not-found response uses the normal failure path; V1 has no special concurrency recovery state.

## Deletion Ownership Contract

### Transaction Deletion Set

The deletion set is derived from seed rows and transfer-pair closure.

Seed rows are all transactions where:

```text
account_id = deleted_account_id
OR transfer_account_id = deleted_account_id
```

For every seed row with a non-null `transfer_pair_id`, include all transactions with the same pair identity:

```text
(ledger_id, transfer_pair_id)
```

Using the ledger and pair ID together prevents a malformed or duplicated pair ID from selecting an unrelated pair in another ledger. Seed lookup is not restricted to the target ledger because the schema does not enforce same-ledger `transfer_account_id` references. This allows deletion to remove a malformed external reference that would otherwise prevent the account row from being deleted.

The complete deletion predicate is therefore:

```text
seed rows
UNION
all rows sharing a non-null (ledger_id, transfer_pair_id) with any seed row
```

The operation must use one set-based predicate or CTE for inspection, effect collection, and deletion. Do not load IDs into a dynamic `IN (...)` list or invoke the public transaction-deletion workflow once per row.

`transaction_count` and `paired_transaction_count` are disjoint:

- direct count: deletion-set rows whose `account_id` equals the selected account;
- paired count: all additional deletion-set rows whose `account_id` differs.

The paired count can include defensive cleanup of a malformed row that references the account even if that row is missing a valid partner.

### Recurring Schedules And Occurrences

Delete every recurring rule where:

```text
source_account_id = deleted_account_id
OR destination_account_id = deleted_account_id
```

This includes active and stopped rules. Deleting the rules cascades to their recurring occurrences through the existing foreign key. Existing transaction links to deleted occurrences use the existing `ON DELETE SET NULL` behavior.

Previously generated regular transactions in the selected account and generated transfer pairs are already included in the transaction deletion set. Any unexpected surviving transaction linked to one of the deleted occurrences remains, with only its occurrence link cleared.

### Preserved Data

Do not delete or hide the account's `transfer_category_id` category. After account deletion, the user may keep, repurpose, hide, or delete it through the existing category workflow.

Do not delete rows from `imports` or `ynab_imports`. Those rows describe import attempts and may span more than one account.

## Financial Recalculation Contract

Inside the deletion transaction and before deleting dependencies, load a compact effect projection for every transaction in the deletion set:

```text
AccountDeletionEffect {
  ledger_id,
  account_id,
  category_id,
  budget_impact,
  date
}
```

Do not hydrate full transaction display DTOs. The deletion domain needs only these fields.

Collapse the effects into:

- the earliest deleted date for each surviving affected account;
- the earliest affected year/month for each `(ledger_id, category_id)` whose deleted row has `budget_impact = true`.

Parse dates fallibly. Malformed legacy data must return an error and roll back instead of panicking during a destructive operation.

After dependency deletion and before deleting the account row:

1. Recalculate each surviving affected account from its earliest deleted date.
2. Recalculate every affected budget category from its earliest affected month.
3. Propagate every recalculation error.
4. Allow existing budget cascade behavior to update later months.

The selected account does not need a running-balance recalculation because it is removed. Its deleted budget-impacting transactions still contribute budget recalculation boundaries.

Reports have no separate stored migration; they derive from the surviving account, transaction, category, and budget data.

## Backend Architecture

### Public Contracts

Add the current-impact response:

```text
AccountDeletionInfo {
  transaction_count,
  paired_transaction_count,
  recurring_rule_count
}
```

Expose two Tauri commands:

```text
account_deletion_info(id) -> AccountDeletionInfo
account_delete(id) -> void
```

The preview uses a read connection. `account_delete` takes the mutable connection, begins the transaction before loading the account, and treats its own dependency resolution as authoritative.

### Layer Ownership

Keep the existing command -> domain -> repository layering.

`desktop/src-tauri/src/db/repositories/transactions.rs` owns:

- the shared set-based deletion predicate;
- direct and additional-row counts;
- compact deletion-effect selection;
- set-based deletion.

The compact `AccountDeletionEffect` type remains internal to the Rust repository/domain boundary rather than becoming a public DTO.

`desktop/src-tauri/src/db/repositories/recurring_transactions.rs` owns:

- count by source-or-destination account;
- set-based delete by source-or-destination account.

`desktop/src-tauri/src/db/repositories/accounts.rs` owns only deletion of the account row.

`desktop/src-tauri/src/domain/accounts.rs` owns preview composition and all transactional orchestration, effect reduction, date validation, recalculation, and commit behavior.

`desktop/src-tauri/src/commands/accounts.rs` and `desktop/src-tauri/src/lib.rs` expose and register the commands.

Do not reuse `domain::transactions::bulk_delete` for this operation. Its behavior and failure semantics are not the required account-level transaction boundary, and account deletion must propagate every budget recalculation error.

### Atomic Deletion Sequence

The domain operation performs:

1. Begin a SQLite transaction.
2. Load the account within that transaction or return not found.
3. Resolve and capture compact transaction effects using the shared deletion predicate.
4. Reduce effects to earliest surviving-account dates and earliest affected category months.
5. Delete active and stopped recurring rules involving the account; their occurrences cascade and linked occurrence IDs are cleared.
6. Delete the complete transaction set with one set-based statement.
7. Recalculate surviving running balances from their earliest affected dates.
8. Recalculate affected categories from their earliest affected months, propagating every error.
9. Delete the account row last.
10. Commit.

Any validation, storage, foreign-key, or recalculation failure rolls back all preceding steps.

After commit, no row may reference the deleted account through:

```text
transactions.account_id
transactions.transfer_account_id
recurring_transactions.source_account_id
recurring_transactions.destination_account_id
```

### Deliberately Absent Infrastructure

V1 adds no:

- schema migration or new index;
- `ON DELETE CASCADE` from accounts;
- account-deleted Tauri event;
- generic cross-entity deletion framework;
- per-row deletion loop;
- background cleanup or deferred recalculation.

This is a rare, user-initiated operation on a local SQLite dataset. Add an index only if profiling shows the set-based deletion query needs one.

## Frontend Architecture

### Types, API, And Hooks

Add the public TypeScript deletion-info type and desktop API wrappers in:

- `desktop/src/types/index.ts`;
- `desktop/src/lib/desktopApi.ts`.

Add the preview query and delete mutation in `desktop/src/hooks/useAccounts.ts`. Do not optimistically remove the account.

After successful deletion, invalidate the affected query roots globally rather than only for the active ledger. Normal data is ledger-local, but the defensive deletion set may remove malformed references and their paired rows from another ledger.

- remove the deleted account detail and deletion-preview queries;
- invalidate account list and detail queries;
- invalidate transaction queries;
- invalidate budget queries;
- invalidate recurring transaction queries;
- invalidate account, category, and category-group deletion-info queries because their counts may have changed;
- invalidate ledger statistics because account and transaction counts changed.

Reports derive from these refreshed inputs and need no separate cache or invalidation path. Categories themselves are retained and their list queries do not need invalidation.

### Components And Navigation

Add `desktop/src/components/accounts/DeleteAccountDialog.tsx` using existing dialog, button, loading, and destructive styles.

Update `desktop/src/components/accounts/AccountsSidebar.tsx` to:

- add the separated `Delete permanently` action;
- hold the account being deleted;
- open the dialog;
- navigate to `/accounts/all` after success only when the deleted account route is active.

### Browser Mock

`desktop/src/native/mock.ts` must own mutable account state rather than serving account lists only from immutable fixtures. Implement preview and deletion so browser-mode success removes:

- the account;
- direct and paired transaction fixtures;
- active and stopped recurring fixtures that use the account.

Mock behavior must not report successful deletion while continuing to display the deleted account.
Account creation in the mock must also create the normal starting-balance transaction, including when its amount is zero. After deletion, the mock must recompute surviving running balances and account balances for any account whose paired rows were removed so browser verification reflects the native workflow.

## Error Behavior

- Preview loading: show the existing spinner pattern; deletion disabled.
- Preview failure: inline reason with Retry and Cancel; deletion disabled.
- Deletion pending: disable actions that could submit twice and show `Deleting...`.
- Deletion failure: keep the dialog open, show the backend reason, and preserve the current UI data.
- Not found: use the normal preview or deletion failure path.
- Recalculation or malformed-date failure: roll back and surface the reason.

## Scope Boundaries

Included:

- permanent deletion of open or closed accounts;
- current three-count impact preview;
- direct transactions and transfer-pair closure;
- active and stopped recurring schedules and occurrence cleanup;
- surviving balance and budget recalculation;
- one confirmation layout;
- required query refresh and selected-route navigation.

Not included:

- changing account type;
- moving or merging transactions into another account;
- converting surviving transfers into regular transactions;
- deleting the account's transfer category;
- undo or automatic backup;
- typed-name confirmation;
- changes to ledger or category deletion;
- new deletion infrastructure intended for unrelated entities.

## Representative Validation

### Rust Domain Tests

Keep the test set focused on account-deletion invariants rather than repeating the existing transfer-type matrix.

- A newly created account previews one starting-balance row; deletion removes the transaction and account.
- A representative budget-impacting account with a transfer reports non-overlapping direct/additional counts, deletes both transfer rows, recalculates the surviving account from the earliest affected date, and recalculates the affected category from the earliest month.
- Deleting a loan or tracking account retains its transfer category.
- Active and stopped recurring rules are removed when the account is source or destination; occurrences follow their cascade lifecycle.
- A malformed external `transfer_account_id` reference is included, while an unrelated identical pair ID in another ledger remains untouched through `(ledger_id, transfer_pair_id)` matching.
- A test-only SQLite trigger forces a late deletion or budget-recalculation failure; the account, transactions, recurring rules, occurrences, balances, and budgets remain unchanged after rollback.
- No transaction or recurring-rule foreign key references the deleted account after success.

### Frontend Tests

- `Delete permanently` is available for open and closed accounts.
- Preview loading and failure disable deletion; Retry works.
- One dialog layout renders all three counts, including zero.
- Copy explicitly states that matching transfer rows in other accounts and recurring schedules are deleted.
- Pending state prevents duplicate submission.
- Failure leaves the dialog open and preserves current data.
- Success calls deletion once, closes the dialog, shows success, and refreshes affected queries.
- Deleting the currently viewed account navigates to `All Accounts`; deleting another account does not.
- Browser mock deletion removes the account and dependent fixture data.

### Manual Verification

Use `npm run dev:codex-web` for the dialog layout and Browser annotations.

Use `npm run dev:codex-tauri` with isolated sample data to verify real SQLite deletion, paired-row removal in surviving accounts, recurring cleanup, budget and balance recalculation, route changes, and persistence after relaunch.

Run `npm run check` before considering the cross-layer financial change complete.

## Implementation Sequence

1. Add the Rust preview DTO plus transaction, recurring, and account repository helpers.
2. Implement preview and atomic deletion in the account domain with focused Rust tests.
3. Register Tauri commands and add TypeScript type/API contracts.
4. Add the account preview query and delete mutation with post-success refresh behavior.
5. Add the single confirmation dialog and sidebar action/navigation.
6. Make browser account fixtures stateful and implement mock dependency removal.
7. Add focused frontend tests, run typecheck and targeted Rust/Vitest tests during iteration, then run the full desktop check and visual/native verification.

## Reviewed Implementation Surface

Expected files:

- `desktop/src-tauri/src/types/dto.rs`
- `desktop/src-tauri/src/db/repositories/accounts.rs`
- `desktop/src-tauri/src/db/repositories/transactions.rs`
- `desktop/src-tauri/src/db/repositories/recurring_transactions.rs`
- `desktop/src-tauri/src/domain/accounts.rs`
- `desktop/src-tauri/src/commands/accounts.rs`
- `desktop/src-tauri/src/lib.rs`
- `desktop/src/types/index.ts`
- `desktop/src/lib/desktopApi.ts`
- `desktop/src/hooks/useAccounts.ts`
- `desktop/src/components/accounts/AccountsSidebar.tsx`
- `desktop/src/components/accounts/DeleteAccountDialog.tsx`
- `desktop/src/native/mock.ts`
- focused Rust and frontend test files adjacent to those modules

Do not add `desktop/src/lib/api.ts` work unless implementation discovers a real call path. Account hooks already use the desktop API wrapper directly.
