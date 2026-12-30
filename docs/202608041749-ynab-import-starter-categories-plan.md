# YNAB Import Starter Categories Implementation Plan

Status: Historical implementation plan (implemented)
Created: 2026-08-04
Last updated: 2026-08-04
Applies to: desktop budget creation and YNAB import onboarding

## Goal

YNAB imports should contain only the required FireBudget system categories plus the imported YNAB structure. Starter categories should appear only when the user explicitly chooses the template setup.

## Adopted Decisions

- **Start with a template** creates system categories plus FireBudget's starter categories.
- **Import from YNAB** creates system categories only and starts the YNAB import wizard.
- An abandoned YNAB import remains an incomplete setup that can restart from file selection.
- Full YNAB import is migration-only and cannot merge into a populated budget.
- Existing budgets with starter-category leftovers are not cleaned automatically.

Every budget retains the required system categories:

- Inflow
- Transfer
- Asset Adjustment

## Central Contracts

### Setup State

```text
create(template) -> ready
create(ynab)     -> ynab_import_pending

ynab_import_pending + failure, exit, or relaunch -> ynab_import_pending
ynab_import_pending + successful atomic import    -> ready
ynab_import_pending + delete                      -> absent
```

There is no `ready -> ynab_import_pending` transition and no pending-to-template conversion.

Keep creation intent separate from persisted state:

```text
LedgerSetupMethod = template | ynab
LedgerSetupStatus = ready | ynab_import_pending
```

- `LedgerSetupMethod` is a required argument to the public ledger-create command.
- `LedgerSetupStatus` is stored on the ledger and exposed through Rust and TypeScript ledger DTOs.
- Preference updates cannot modify setup status.
- The Rust ledger domain owns the pending-to-ready transition.
- Zustand continues to persist only `activeLedgerId` and does not duplicate setup status.

### Import Eligibility

Before creating the mandatory import snapshot, the backend must verify:

1. The ledger exists and is `ynab_import_pending`.
2. It has no accounts.
3. It has no non-system category groups or categories.
4. It has no budget rows.

Transactions and recurring rules cannot exist without accounts because their foreign keys are enforced. Successful-attempt history is not an authorization input: a successful import changes the ledger to `ready`, and `ready -> ynab_import_pending` is impossible.

Parsing is read-only and does not need the full eligibility check. Import execution is the data-safety boundary.

## Implementation Work Items

### 1. Persist Ledger Setup Status

Add migration 11 to `desktop/src-tauri/src/db/migrations.rs`:

```sql
ALTER TABLE ledgers
ADD COLUMN setup_status TEXT NOT NULL DEFAULT 'ready'
CHECK (setup_status IN ('ready', 'ynab_import_pending'));
```

The default migrates existing ledgers and older restored backups to `ready`. Backup restore already runs all current migrations before replacing the active database.

Propagate `setup_status` through:

- `desktop/src-tauri/src/types/dto.rs`
- `desktop/src-tauri/src/db/repositories/ledgers.rs`
- `desktop/src/types/index.ts`
- `desktop/src/lib/desktopApi.ts`
- Ledger fixtures and test literals

Update ledger list, get, and insert operations to hydrate or persist the field. Leave the existing preference-update SQL unchanged so it cannot write setup status. Do not add a general repository status-transition API; the import transaction performs its one conditional transition directly.

Extend `validateLedger` to require `setup_status` and reject values other than `ready` or `ynab_import_pending`. The setup gate must not authorize normal UI from an unchecked backend string.

Acceptance criteria:

- Existing ledgers load as `ready` after migration.
- Invalid stored values are rejected by SQLite.
- Missing or unknown setup-status values are rejected by the frontend runtime validator.
- Ledger list, get, create, and mock responses include setup status.
- Sample budgets remain `ready`.

### 2. Split Ledger Creation With Minimal Contract Churn

Pass `setup_method` as a separate required argument to the public `ledger_create` command. Add one setup-aware domain entry point while keeping the existing `CreateLedgerInput`, template-default `create_ledger`, sample helpers, and private `include_starter_template` mechanism.

Within the existing creation transaction:

- `template` inserts the ledger, system categories, starter categories, and `ready` status.
- `ynab` inserts the ledger, system categories only, and `ynab_import_pending` status.

Relevant files:

- `desktop/src-tauri/src/commands/ledgers.rs`
- `desktop/src-tauri/src/domain/ledgers.rs`
- `desktop/src/hooks/useLedgers.ts`
- `desktop/src/lib/desktopApi.ts`
- `desktop/src/lib/api.ts`

Acceptance criteria:

- Both paths remain all-or-nothing.
- Unknown setup methods fail validation.
- Existing template and sample behavior remains unchanged.
- YNAB creation contains no starter groups or categories.
- Existing Rust constructors do not require mechanical setup-method additions.

### 3. Make the Setup Choice Truthful

Replace the existing setup actions with two equally weighted choices:

- **Start with a template**
  - “Start with common categories you can rename or delete.”
- **Import from YNAB**
  - “Create this budget from your YNAB export. FireBudget won't add starter categories.”

Navigation remains:

- Template creation -> `/budget`
- YNAB creation -> `/import/ynab`

Preserve active-ledger selection and query-cache seeding before navigation.

Relevant file: `desktop/src/components/ledgers/NewLedgerDialog.tsx`.

### 4. Gate Pending Ledgers Inside the Existing Shell

Use only `desktop/src/router.tsx` and `desktop/src/screens/BootstrapGate.tsx` for the setup gate. Do not add a second route tree, a dedicated recovery-screen file, or changes inside `RecurringLifecycleCoordinator`.

Change the ledger shell to pass a bare `Outlet` into `BootstrapGate`. After active-ledger validation, the gate renders:

- `ready` on a normal ledger route: `RecurringLifecycleCoordinator`, `Layout`, and the outlet.
- `ready` on a newly entered or refreshed `/import/ynab`: redirect to `/budget`.
- `ynab_import_pending` on `/import/ynab`: the bare import outlet without the normal layout or recurring coordinator.
- `ynab_import_pending` on another ledger route: a small inline recovery state.

Preserve the existing import-complete summary without adding persisted wizard state. When the current `/import/ynab` mount began while that ledger was pending, keep a session-local allowance keyed to the ledger ID. That one mounted wizard may remain visible after the successful import refetch changes the ledger to `ready`; leaving the route or remounting clears the allowance. A later direct visit by a ready ledger still redirects to `/budget`.

The recovery state contains:

- **Setup incomplete**
- **Resume YNAB import**
- **Return to budgets**

Resuming mounts a fresh `YnabImportScreen` and restarts at file selection.

Acceptance criteria:

- Pending ledgers cannot render budget, account, transaction, report, settings, or sidebar content.
- Recurring lifecycle work does not run for a pending ledger.
- Ready ledgers behave unchanged.
- A successful in-session import still shows the existing completion summary and **Go to budget** action.
- Reloading or newly entering `/import/ynab` for a ready ledger redirects to `/budget`.
- Quit and relaunch preserves pending status and allows a fresh upload attempt.

### 5. Guard Execution and Commit Readiness Atomically

Keep a single eligibility helper in the YNAB import orchestration path. Run it once while holding the existing database mutex and before creating the mandatory snapshot. The same connection lock remains held through snapshot and execution, so another app command cannot populate the ledger between the check and the import transaction.

Keep the existing YNAB audit lifecycle rather than refactoring it into the financial transaction. Audit history is diagnostic, not authorization.

Recommended execution order:

1. Lock the database connection.
2. Verify pending status and the reduced pristine footprint.
3. Create the mandatory pre-import snapshot.
4. Run the existing audit-attempt and financial import flow.
5. Immediately before the existing financial transaction commits, execute:

   ```sql
   UPDATE ledgers
   SET setup_status = 'ready'
   WHERE id = ?1 AND setup_status = 'ynab_import_pending';
   ```

6. Require exactly one updated ledger row; otherwise fail and roll back.
7. Commit imported domain data and ready status together.

On failure:

- Imported financial and domain records roll back.
- The ledger remains `ynab_import_pending`.
- Existing failed-attempt diagnostics may survive.
- Retry remains available.

Emit `EVENT_IMPORT_COMPLETE` only when `result.success` is true. After success, invalidate or refetch both the ledger list and ledger detail in addition to existing financial queries so cached pending state cannot trap the user in recovery.

Relevant files:

- `desktop/src-tauri/src/domain/ynab_import.rs`
- `desktop/src-tauri/src/domain/imports.rs`
- `desktop/src-tauri/src/commands/imports.rs`
- `desktop/src/components/ynab-import/ImportProgressStep.tsx`

Acceptance criteria:

- Ready or non-pristine ledgers fail before snapshot or mutation.
- Import failure leaves no partial imported financial or domain data.
- Import failure leaves the ledger pending and retryable.
- Successful imported data and the ready transition commit together.
- Successful completion exits the pending frontend state without relaunching.

### 6. Remove Every Existing-Budget Import Entry Point

Remove in-place YNAB migration actions from:

- `desktop/src/screens/BudgetSettingsScreen.tsx`
- `desktop/src/components/budget/BudgetView.tsx`
- `desktop/src/components/transactions/TransactionTable.tsx`

Adjust Settings copy to describe export only and remove unused imports. Afterward, `/import/ynab` should appear only in routing, new-budget setup, pending recovery, the wizard, and tests.

Do not add a Settings shortcut for creating a new YNAB budget in this MVP. YNAB migration remains discoverable through **New Budget**.

### 7. Keep Browser Mock Changes Ledger-Only

Add `setup_status: ready` to the base ledger fixture and add a ledger collection to the existing `MockState`.

Make only these operations stateful:

- Create ledger
- List ledgers
- Get ledger
- Delete ledger
- Change a pending ledger to ready after successful mock YNAB execution

Do not model imported financial rows or add a separate predefined pending scenario. A YNAB-created mock ledger supplies pending coverage. Fresh mock instances and tests must remain isolated.

Relevant files:

- `desktop/src/native/fixtures.ts`
- `desktop/src/native/mock.ts`
- `desktop/src/native/__tests__/mockNativeApi.test.ts`

### 8. Use Proportional Coverage

Backend coverage:

- Migration defaults existing ledgers to ready.
- Keep the existing template-category test.
- Add one YNAB-creation footprint test.
- Ready ledgers reject YNAB import.
- One small table-driven test proves each forbidden pending-ledger footprint is rejected: accounts, non-system category groups, non-system categories, and budget rows.
- Extend the existing rollback test to assert pending status and no imported domain rows.
- Retry after failure succeeds.
- Successful import and ready status commit together.

Frontend coverage:

- Ledger validation rejects a missing or unknown setup status.
- One dialog test covers labels, descriptions, setup-method payload, active ledger, and destination.
- Focused gate tests prove pending import bypasses layout and recurring work, other pending routes show recovery, and the current successful wizard session retains its completion summary while a new ready-ledger entry redirects.
- Import success invalidates ledger list and detail.
- One consolidated mock lifecycle test covers creation, refetch, pending, success, and ready state.
- A final repository search confirms populated-budget import actions are gone.

Do not add dedicated tests for old-backup restore, every removed link, exact wizard remount state, or imported mock financial records. Existing restore migration coverage, initial wizard state, the repository search, and native verification cover those boundaries proportionally.

Run focused tests during implementation, followed by:

```bash
cd desktop
npm run check
```

Native verification through `npm run dev:codex-tauri`:

1. Create a template budget and confirm starter categories exist.
2. Create a YNAB budget and confirm starter categories are absent.
3. Leave, quit, relaunch, and verify the recovery state.
4. Resume and confirm upload starts fresh.
5. Exercise an import failure and confirm no partial domain data.
6. Retry and complete a representative YNAB import.
7. Confirm the existing completion summary remains visible until **Go to budget** is used.
8. Confirm imported categories, historical budgets, transactions, accounts, and transfers.
9. Confirm the ledger becomes ready and no FireBudget starter categories appear.

## Lean Implementation Sequence

1. Migration, ledger hydration, TypeScript field, and fixture default.
2. Setup-aware creation and its focused Rust coverage.
3. Eligibility helper, atomic ready transition, event fix, and import coverage.
4. Existing router and BootstrapGate changes with focused gate coverage.
5. Dialog copy and payload plus ledger-only stateful mock behavior.
6. Removal of legacy import entry points.
7. Targeted tests, complete desktop check, and native verification.

## Boundaries and Non-Goals

- No pending-to-template conversion.
- No setup badge or direct resume action on the budget-list card.
- No preservation of selected files or exact wizard progress.
- No success-screen redesign.
- No Settings shortcut for creating a new YNAB budget.
- No automatic cleanup of existing imported budgets.
- No starter-category toggle or dedicated **Start blank** option.
- No YNAB merge into populated budgets.
- No broad setup-status guards across every ordinary Tauri command.
- No persisted file paths, CSV contents, or personal finance rows beyond the existing import model.
- No second route tree, screen fork, or native-access bypass.

## Residual Risks and Rollback

- Audit success remains outside the financial transaction. A rare audit-write failure could leave imported data ready with stale audit metadata, but it cannot permit another migration because authorization uses ledger setup status.
- Frontend gating prevents normal UI and recurring lifecycle behavior; it is not intended as protection against arbitrary hostile direct IPC calls. Import execution still enforces pending status and the reduced pristine footprint.
- An older binary ignores `ynab_import_pending`. Downgrading is safe when no pending ledger exists. Before downgrading, complete or delete pending ledgers using the newer binary. Restore an appropriate backup only when that cleanup is not possible.
- Existing ready ledgers and existing imported ledgers are not automatically changed or cleaned.
