# Budgeting Concepts

Status: Current reference
Last updated: 2026-06-19
Applies to: `desktop/` budgeting behavior

FireBudget uses zero-based monthly budgeting. Users assign money to categories, record transaction activity, and carry available balances forward across months.

## Budget Structure

A ledger has category groups. Category groups contain categories.

Examples:

- Fixed Expenses
- Everyday Spending
- Savings
- Debt Payments
- Income

Budget rows are tracked per category, year, and month.

## Monthly Budget Values

Each category-month has three key values:

- `budgeted`: money assigned to the category in that month.
- `activity`: sum of budget-impacting transaction amounts for that category in that month.
- `available`: money left in the category after previous available balance, current budgeted amount, and current activity.

The category formula is:

```text
available = previous_available + budgeted + activity
```

Positive available means money remains in the category. Negative available means the category is overspent.

## Rollover

Available balances roll from month to month by category.

Changing a past month can change the available value for later months because later months depend on the previous available balance.

## Available To Budget

Available-to-budget is a ledger-month summary, not a category value. It represents money that has not yet been assigned to categories after considering budget-impacting inflows, outflows, assigned amounts, and prior rollover behavior.

Do not calculate available-to-budget ad hoc in UI components. Use the Rust/domain summary returned by the app data layer.

## Activity

Activity is based only on transactions that affect the budget.

Budget-impacting transaction rules depend on account type and transfer type. See [Financial domain rules](financial-domain-rules.md).

## Cascading Behavior

Budget and transaction changes can cascade into future months.

Changes that cascade:

- Updating a category's `budgeted` amount for a month affects that month and future months for the same category.
- Adding, editing, deleting, or recategorizing a budget-impacting transaction affects activity and available balances from the transaction month forward.
- Moving a transaction between dates can affect both the old month path and the new month path.
- Moving a transaction between categories can affect both the old category path and the new category path.
- Transfer edits can affect both paired transactions and every impacted account/category path.

Implementation rules:

- Keep cascade calculation in the Rust/domain and repository layers.
- Avoid recursive month-by-month UI calculations.
- Recalculate from the earliest affected month for each affected category.
- Keep running-balance recalculation in the domain layer for affected account/date paths.
- Tests for budgeting or transaction changes should cover at least one future-month effect when behavior can cascade.

## Bulk Budget Actions

Bulk budget actions are suggestions or batch assignments, not separate domain rules. They should still write normal category-month budget rows and use the same cascade behavior as manual edits.

Common calculation inputs include:

- last month budgeted
- last month spent
- average budgeted over a recent window
- average spent over a recent window
- reset to zero
- cover current spending
