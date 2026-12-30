// Edit, then delete, last month's transactions. Proves both changes recompute
// the register's running balances and cascade into the next month's category
// Available (docs/budgeting-concepts.md).
import {
  addTransaction,
  assign,
  categoryAmount,
  createAccount,
  createBudget,
  fillTransaction,
  goToMonth,
  monthLabel,
  openAccount,
  openBudget,
  readyToAssign,
  registerCell,
  registerRow,
  sidebarBalance,
  usDate,
} from '../helpers'

const now = new Date()
const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
const dayOfLastMonth = (day: number) => usDate(new Date(lastMonth.getFullYear(), lastMonth.getMonth(), day))

async function expectGroceries(lastMonthAvailable: string, thisMonthAvailable: string) {
  await openBudget()
  await goToMonth(lastMonth)
  await expect(categoryAmount('Groceries', 'available')).toHaveText(lastMonthAvailable)
  await expect(readyToAssign(monthLabel(lastMonth))).toHaveText('$850.00')
  await goToMonth(now)
  await expect(categoryAmount('Groceries', 'available')).toHaveText(thisMonthAvailable)
  await expect(readyToAssign(monthLabel(now))).toHaveText('$850.00')
}

describe('Edit and delete a past transaction', () => {
  it('recomputes running balances and the next month', async () => {
    await createBudget('E2E Edit Delete')
    await createAccount('Checking', 'Cash', '0')
    await openAccount('Checking')
    await addTransaction({ date: dayOfLastMonth(1), payee: 'Payroll', category: 'Available to Budget', inflow: '1000' })
    await addTransaction({ date: dayOfLastMonth(10), payee: 'Corner Market', category: 'Groceries', outflow: '50' })
    await addTransaction({ date: dayOfLastMonth(20), payee: 'Harbour Bakery', category: 'Groceries', outflow: '30' })
    await expect(registerCell('Harbour Bakery', 'balance')).toHaveText('920.00')

    await openBudget()
    await goToMonth(lastMonth)
    await assign('Groceries', '150')
    await expectGroceries('70.00', '70.00')

    // Edit: 50 -> 70 moves every later running balance and next month's carry.
    await openAccount('Checking')
    await registerCell('Corner Market', 'payee').click()
    await fillTransaction({ outflow: '70' })
    await expect(registerCell('Corner Market', 'outflow')).toHaveText('70.00')
    await expect(registerCell('Corner Market', 'balance')).toHaveText('930.00')
    await expect(registerCell('Harbour Bakery', 'balance')).toHaveText('900.00')
    await expect(sidebarBalance('Checking')).toHaveText('Checking$900.00')
    await expectGroceries('50.00', '50.00')

    // Delete the later row.
    await openAccount('Checking')
    await registerCell('Harbour Bakery', 'select').$('button').click()
    await $('button[aria-label="Delete 1 transaction"]').click()
    await $('//button[normalize-space(.)="Delete 1 Transaction"]').click()
    await registerRow('Harbour Bakery').waitForDisplayed({ reverse: true })
    await expect(registerCell('Starting Balance', 'balance')).toHaveText('930.00')
    await expect(sidebarBalance('Checking')).toHaveText('Checking$930.00')
    await expectGroceries('80.00', '80.00')
  })
})
