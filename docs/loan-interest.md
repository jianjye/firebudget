# Automated Loan Interest

Status: Current reference
Last updated: 2026-09-25
Applies to: `desktop/` desktop app

FireBudget supports an optional v1 estimate for `loan` accounts. It is intended
to keep a useful running liability balance while allowing occasional statement
matching; it is not a bank-exact loan servicing engine.

## Calculation model

The method is **monthly reducing balance · Actual/365**:

```text
period interest = opening balance magnitude
                × annual rate
                × calendar days in the rate period
                ÷ 365
```

The monthly opening balance is the loan balance immediately before the first
day of the month. Interest is rounded to the ledger's minor unit after all
rate segments for the month have been added. A mid-month rate change splits
the calendar days but keeps the same opening balance for each segment.

Payments retain their actual transaction dates. Under this v1 model, a payment
made during a month (for example, the 9th) changes that month's closing
balance and therefore the following month's opening balance; it does not
change the current month's interest base. This is deliberately different from
true daily-balance accrual.

The one exception is the account's `Starting Balance`. It states the balance
as the day begins, so a Starting Balance dated on the first of a month is part
of that month's opening balance. Backdating it to the accrual start month's
first day therefore accrues interest for that first month.

## Rate history

Rates are effective-dated records. Adding a rate never overwrites an earlier
rate. A change effective on the first day of a month applies to the whole
month; a change effective during a month splits that month's calculation by
calendar day. Historical changes show an impact preview before they are saved.

## Projection and materialization

The individual loan account view shows the current month's projected interest.
The projection is informational and does not change balances, budgets, or
transactions.

New setup requires a first-of-month accrual start date and an explicit native
configuration preview before activation. The preview shows the exact first
opening balance, completed-month backfill count and total, first projected
month, and current-month projection. The browser does not duplicate the loan
calculation formula.

The active accrual start cannot be edited through general settings, so changing
a transaction label cannot silently expand or truncate generated history.

Completed months are materialized on app activity through the frontend
lifecycle coordinator (startup, focus/visibility changes, and the daily timer).
The generated transaction is dated to the last day of its accrual month. The
operation is idempotent: each loan and accrual month has at most one generated
posting. The native command remains available for a manual retry, but native
startup does not perform a second sweep.

Lifecycle failures are reported per loan and are distinct from a bounded
catch-up that still has more completed months due. One broken loan does not
prevent other configured loans from materializing.

Generated interest increases the loan liability and has `budget_impact = false`.
The regular loan payment remains a normal transfer on its actual date and is
not double-counted as a separate budget expense.

Generated transaction rows are marked `Auto`, cannot be edited, selected for
bulk actions, or cleared, and open a read-only posting detail with the opening
balance, period segments, rates, and calculated amount. Deleting a generated
row is never possible; use refresh to replace it. Generated rows and statement
adjustments are both labeled with the system category **Loan Interest & Fees**
so they are easy to spot and filter; the label is informational only —
`budget_impact` stays `false`, so Ready to Assign and spending reports are
unaffected.

## Refresh and reconciliation

Editing a historical payment or rate can change later opening balances and
interest. The account view exposes a refresh flow that previews affected
months, labels mutable generated rows as **Needs refresh**, and leaves
reconciled periods unchanged. Only generated rows are eligible for
replacement; manually entered rows are not rewritten.

If the estimate differs from a statement, use **Match statement balance** on a
month-end date. FireBudget computes the difference between the statement
closing balance and the ledger balance on that date and adds it as a plain,
fully editable transaction dated on the statement date, categorized as
**Loan Interest & Fees**. When the balance already matches, no transaction is
created. Matching twice simply adds a second adjustment row. Because the
adjustment is an ordinary ledger row, future interest accrues from the
corrected balance automatically; there is no separate checkpoint or protected
period.

The statement dialog accepts the positive amount owed shown by the bank and
converts it to the signed negative loan balance used by FireBudget. It shows
the current owed estimate and the adjustment delta so zero balances and
positive/asset-side ledger values remain visible rather than being silently
passed through `abs()`.

A mistaken match is unwound by editing or deleting the adjustment row like any
other transaction. There is no special badge or locked state: after the
adjustment row is gone the ledger simply returns to its previous shape, and a
later match creates a fresh adjustment if one is still needed.

Enabled loans run a non-mutating recalculation check and show a persistent
**Needs refresh** action only when mutable generated periods differ from the
current calculation.

## Limitations

This feature does not implement true daily-balance accrual, payment-to-
principal/interest allocation, amortization schedules, flat-rate hire purchase,
fees, moratoriums, redraw/flexi behavior, Islamic financing variants, or
bank-specific rounding and repricing rules. Use statement matching for
occasional drift.
