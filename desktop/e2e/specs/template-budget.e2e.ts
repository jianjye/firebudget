// Template budget: a cash account with a starting balance, one categorized
// outflow, and an assignment in the current month. Proves account creation,
// transaction entry and budget assignment reach the domain and come back as
// balances and Ready to Assign.
import {
  accountTotal,
  addTransaction,
  assign,
  categoryAmount,
  createAccount,
  createBudget,
  monthLabel,
  openAccount,
  openBudget,
  readyToAssign,
  registerCell,
  sidebarBalance,
} from '../helpers'

describe('Template budget', () => {
  it('tracks a starting balance, an outflow and an assignment', async () => {
    await createBudget('E2E Template Budget')
    await createAccount('Checking', 'Cash', '2500')
    await expect(sidebarBalance('Checking')).toHaveText('Checking$2,500.00')

    await openAccount('Checking')
    await addTransaction({ payee: 'Corner Market', category: 'Groceries', outflow: '42.50' })

    await expect(registerCell('Corner Market', 'balance')).toHaveText('2,457.50')
    await expect(registerCell('Starting Balance', 'balance')).toHaveText('2,500.00')
    await expect(accountTotal('balance')).toHaveText('$2,457.50')
    await expect(sidebarBalance('Checking')).toHaveText('Checking$2,457.50')

    await openBudget()
    const month = monthLabel(new Date())
    await expect(readyToAssign(month)).toHaveText('$2,500.00')

    await assign('Groceries', '300')

    await expect(categoryAmount('Groceries', 'budgeted')).toHaveText('300.00')
    await expect(categoryAmount('Groceries', 'outflows')).toHaveText('-42.50')
    await expect(categoryAmount('Groceries', 'available')).toHaveText('257.50')
    await expect(readyToAssign(month)).toHaveText('$2,200.00')
  })
})
