// Cash -> credit transfer (a card payment). Proves the paired rows land in both
// registers and, per docs/financial-domain-rules.md, a cash -> credit
// `regular_transfer` is pure movement: Ready to Assign and category outflows
// don't change.
import {
  accountTotal,
  addTransaction,
  createAccount,
  createBudget,
  monthLabel,
  monthTotal,
  openAccount,
  openBudget,
  readyToAssign,
  registerCell,
  sidebarBalance,
} from '../helpers'

describe('Transfer', () => {
  it('pays a credit card from checking without touching the budget', async () => {
    await createBudget('E2E Transfer')
    await createAccount('Checking', 'Cash', '2500')
    await createAccount('Visa', 'Credit', '-300')
    await expect(sidebarBalance('Visa')).toHaveText('Visa-$300.00')

    // A credit starting balance counts against Ready to Assign.
    const month = monthLabel(new Date())
    await openBudget()
    await expect(readyToAssign(month)).toHaveText('$2,200.00')

    await openAccount('Checking')
    await addTransaction({ transferTo: 'Visa', outflow: '200' })

    await expect(registerCell('Transfer: Visa', 'outflow')).toHaveText('200.00')
    await expect(registerCell('Transfer: Visa', 'balance')).toHaveText('2,300.00')
    await expect(accountTotal('balance')).toHaveText('$2,300.00')

    await openAccount('Visa')
    await expect(registerCell('Transfer: Checking', 'inflow')).toHaveText('200.00')
    await expect(registerCell('Transfer: Checking', 'balance')).toHaveText('-100.00')
    await expect(accountTotal('balance')).toHaveText('-$100.00')

    await expect(sidebarBalance('Checking')).toHaveText('Checking$2,300.00')
    await expect(sidebarBalance('Visa')).toHaveText('Visa-$100.00')

    await openBudget()
    await expect(readyToAssign(month)).toHaveText('$2,200.00')
    await expect(monthTotal(month, 'Outflows')).toHaveText('0.00')
  })
})
