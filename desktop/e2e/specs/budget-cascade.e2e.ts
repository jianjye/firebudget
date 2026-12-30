// Changing a past month's assignment on the Budget screen. Proves the change
// flows forward into every later month (including a future month nobody has
// assigned yet) while the month before it stays as it was, in both the
// "1 Month" and side-by-side "3 Months" and "6 Months" views
// (docs/budgeting-concepts.md).
import {
  addTransaction,
  assign,
  categoryAmount,
  click,
  createAccount,
  createBudget,
  goToMonth,
  monthLabel,
  openAccount,
  openBudget,
  readyToAssign,
  usDate,
} from '../helpers'

const now = new Date()
const month = (offset: number) => new Date(now.getFullYear(), now.getMonth() + offset, 1)
const twoMonthsAgo = month(-2)
const lastMonth = month(-1)
const thisMonth = month(0)
const nextMonth = month(1)
const dayOf = (date: Date, day: number) => usDate(new Date(date.getFullYear(), date.getMonth(), day))

// Groceries Available and Ready to Assign per month, read one month at a time.
async function expectMonths(expected: [Date, string, string][]) {
  for (const [date, available, ready] of expected) {
    await goToMonth(date)
    await expect(categoryAmount('Groceries', 'available')).toHaveText(available)
    await expect(readyToAssign(monthLabel(date))).toHaveText(ready)
  }
}

describe('Budget cascade', () => {
  it('flows a past assignment change forward, never backward', async () => {
    await createBudget('E2E Budget Cascade')
    await createAccount('Checking', 'Cash', '0')
    await openAccount('Checking')
    await addTransaction({ date: dayOf(twoMonthsAgo, 1), payee: 'Payroll', category: 'Available to Budget', inflow: '1000' })
    await addTransaction({ date: dayOf(lastMonth, 10), payee: 'Corner Market', category: 'Groceries', outflow: '60' })

    await openBudget()
    for (const date of [twoMonthsAgo, lastMonth, thisMonth]) {
      await goToMonth(date)
      await assign('Groceries', '100')
    }

    // Available carries forward (100, 100 - 60 + 100, + 100); next month has no
    // assignment and simply carries this month's balance.
    await expectMonths([
      [twoMonthsAgo, '100.00', '$900.00'],
      [lastMonth, '140.00', '$800.00'],
      [thisMonth, '240.00', '$700.00'],
      [nextMonth, '240.00', '$700.00'],
    ])

    // Raise last month's assignment by 50.
    await goToMonth(lastMonth)
    await assign('Groceries', '150')
    await expect(categoryAmount('Groceries', 'budgeted')).toHaveText('150.00')

    await expectMonths([
      [twoMonthsAgo, '100.00', '$900.00'], // earlier month untouched
      [lastMonth, '190.00', '$750.00'],
      [thisMonth, '290.00', '$650.00'],
      [nextMonth, '290.00', '$650.00'],
    ])

    // The side-by-side view centres on this month: last, this, next.
    await click('3 Months')
    await click('This Month')
    const columns: [Date, string, string][] = [
      [lastMonth, '190.00', '$750.00'],
      [thisMonth, '290.00', '$650.00'],
      [nextMonth, '290.00', '$650.00'],
    ]
    for (const [index, [date, available, ready]] of columns.entries()) {
      await expect($(`(//div[@role="columnheader"]//span[normalize-space(.)="${monthLabel(date)}"])`)).toBeDisplayed()
      await expect(categoryAmount('Groceries', 'available', index + 1)).toHaveText(available)
      await expect(readyToAssign(monthLabel(date))).toHaveText(ready)
    }
    await expect(categoryAmount('Groceries', 'budgeted', 1)).toHaveText('150.00')
    await expect(categoryAmount('Groceries', 'outflows', 1)).toHaveText('-60.00')

    // The 6-month view needs a wide window. It shows four months back, this
    // month, then next month, so two months ago is column 3.
    await browser.setWindowSize(2100, 1100)
    // The tab is disabled until the page has measured its new width. The driver's own
    // enabled check keeps reporting the old state, so read it from the DOM.
    const sixMonths = $('//button[normalize-space(.)="6 Months"]')
    await browser.waitUntil(async () => !(await sixMonths.getProperty('disabled')))
    await sixMonths.click()
    const expectSixMonthColumns = async (firstColumn: number) => {
      const wide: [Date, string][] = [
        [twoMonthsAgo, '100.00'],
        [lastMonth, '190.00'],
        [thisMonth, '290.00'],
        [nextMonth, '290.00'],
      ]
      for (const [index, [date, available]] of wide.entries()) {
        await expect($(`(//div[@role="columnheader"]//span[normalize-space(.)="${monthLabel(date)}"])`)).toBeDisplayed()
        await expect(categoryAmount('Groceries', 'available', firstColumn + index)).toHaveText(available)
      }
    }
    await expectSixMonthColumns(3)
    await expect(categoryAmount('Groceries', 'outflows', 4)).toHaveText('-60.00')

    // Moving the range still loads real figures: one month forward shifts every
    // column left, and a full-screen jump away and back shows them again.
    await $('//button[@aria-label="Next month"]').click()
    await expectSixMonthColumns(2)
    await $('//button[@aria-label="Previous month"]').click()
    await $('//button[@aria-label="Back 6 months"]').click()
    await expect($(`(//div[@role="columnheader"]//span[normalize-space(.)="${monthLabel(twoMonthsAgo)}"])`)).not.toBeDisplayed()
    // Six months nobody has opened before still load: the table stays, with no error.
    await expect($('//div[@role="table"]')).toBeDisplayed()
    await expect(categoryAmount('Groceries', 'available', 6)).toHaveText('0.00')
    await $('//button[@aria-label="Forward 6 months"]').click()
    await expectSixMonthColumns(3)
  })
})
