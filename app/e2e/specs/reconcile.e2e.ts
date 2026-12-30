// Clear two of three rows, then reconcile. Proves the cleared flag and the
// reconcile lock round-trip through the domain and drive the account header.
import {
  accountTotal,
  addTransaction,
  click,
  clickStartingWith,
  createAccount,
  createBudget,
  openAccount,
  registerCell,
} from '../helpers'

function clearedToggle(payee: string) {
  return registerCell(payee, 'cleared').$('button')
}

describe('Clear and reconcile', () => {
  it('locks the cleared rows and leaves the uncleared one open', async () => {
    await createBudget('E2E Reconcile')
    await createAccount('Checking', 'Cash', '1000')
    await openAccount('Checking')
    await addTransaction({ payee: 'Corner Market', category: 'Groceries', outflow: '40' })
    await addTransaction({ payee: 'Fuel Stop', category: 'Transportation', outflow: '60' })

    await clearedToggle('Starting Balance').click()
    await clearedToggle('Corner Market').click()
    await expect(clearedToggle('Corner Market')).toHaveAttribute('aria-label', 'Mark transaction uncleared')

    await expect(accountTotal('cleared')).toHaveText('$960.00')
    await expect(accountTotal('uncleared')).toHaveText('-$60.00')
    await expect(accountTotal('balance')).toHaveText('$900.00')

    await clickStartingWith('Reconcile')
    await expect($('//h2[normalize-space(.)="Reconcile transactions"]')).toBeDisplayed()
    await expect($('//p[normalize-space(.)="Cleared Balance"]/following-sibling::p[1]')).toHaveText('$960.00')
    await expect($('//p[starts-with(normalize-space(.), "Should match your statement balance.")]'))
      .toHaveText('Should match your statement balance. 2 transactions will be locked.')
    await click('Reconcile')
    await $('//h2[normalize-space(.)="Reconcile transactions"]').waitForDisplayed({ reverse: true })

    await expect(clearedToggle('Starting Balance')).toHaveAttribute('aria-label', 'Transaction reconciled and locked')
    await expect(clearedToggle('Corner Market')).toHaveAttribute('aria-label', 'Transaction reconciled and locked')
    await expect(clearedToggle('Fuel Stop')).toHaveAttribute('aria-label', 'Mark transaction cleared')
    await expect($('//button[starts-with(normalize-space(.), "Reconcile")]')).toBeDisabled()

    await expect(accountTotal('cleared')).toHaveText('$960.00')
    await expect(accountTotal('balance')).toHaveText('$900.00')
  })
})
