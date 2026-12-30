# Loan-interest UI shard

These components are intentionally isolated so an account screen can choose its own layout and entry points. Import from `@/components/loan-interest`.

## Typical wiring

The account screen hosts `LoanInterestSettingsOverview` inside a standard `DialogContent` and owns every follow-up dialog itself (the overview only receives callbacks):

```tsx
<Dialog open={open} onOpenChange={setOpen}>
  <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
    <DialogHeader className="sr-only">
      <DialogTitle>Loan interest</DialogTitle>
      <DialogDescription>Review the rate history and manage interest automation.</DialogDescription>
    </DialogHeader>
    <LoanInterestSettingsOverview
      details={details}
      onAddRate={() => { setOpen(false); setRateDialogOpen(true) }}        // LoanInterestRateChangeDialog
      onRecalculate={() => { setOpen(false); setRecalculationOpen(true) }} // LoanInterestRecalculationDialog
      onMatchStatement={() => { setOpen(false); setMatchOpen(true) }}      // LoanInterestMatchStatementDialog
      isActionPending={isFetching}
    />
  </DialogContent>
</Dialog>
```

For an account with no `details.settings`, show a labeled `Set up interest` action near the account title and open `LoanInterestSetupDialog` with the account id. Setup requires an explicit first-of-month start date and a native configuration preview before activation; the preview owns the opening balance and backfill figures. `LoanInterestProjectionSummary` accepts either an already-loaded `projection` or `accountId` + `year` + `month`; the latter uses `useLoanInterestProjection`.

The dialogs own their mutation calls through `useLoanInterestMutations`:

- `LoanInterestSetupDialog`
- `LoanInterestRateChangeDialog`
- `LoanInterestRecalculationDialog`
- `LoanInterestMatchStatementDialog`

`LoanInterestPostingDetail` is a presentational panel; `LoanInterestPostingDetailDialog` can load a posting by account/posting id.

## Contract notes

- Amounts are integer minor units and are formatted with `useLedgerFormat` / existing formatter utilities.
- Rates are integer micropct (`4.85%` is `4_850_000`).
- Generated interest is explicitly described as no-budget-impact and read-only.
- Generated interest and statement adjustments share the `Loan Interest & Fees` system category (label only; `budget_impact` stays `false`).
- The payment timing rule is visible in the projection breakdown and rate-change preview: payments during a month affect the following month's interest base.
- Statement matching requires a month-end date in v1. Users enter a positive amount owed from the statement; the dialog converts it to FireBudget's signed negative loan balance and shows the owed estimate and the adjustment delta. A match adds a plain, editable transaction rather than a special record.

