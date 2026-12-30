// @e2e-file-picks fixtures/csv/dmy-statement.csv
// CSV import into a DD/MM/YYYY budget. The fictional fixture lists rows out of
// order and includes 25/08, which no MM/DD parse accepts, so the running
// balances below only line up if every date was read day-first.
import {
  accountTotal,
  click,
  createAccount,
  createBudget,
  openAccount,
  registerCell,
  sidebarBalance,
} from '../helpers'

describe('CSV import', () => {
  it('imports a DMY statement into a cash account', async () => {
    await createBudget('E2E CSV Import', { dateFormat: 'DD/MM/YYYY' })
    await createAccount('Checking', 'Cash', '1000')
    await openAccount('Checking')

    await click('Import from File')
    await expect($('//h2[normalize-space(.)="Import from CSV"]')).toBeDisplayed()
    await expect($('//div[normalize-space(.)="3 transactions will be imported from dmy-statement.csv into"]')).toBeDisplayed()
    await click('Import Transactions')
    await $('//h2[normalize-space(.)="Import from CSV"]').waitForDisplayed({ reverse: true })

    await expect(registerCell('Harbour Bakery', 'date')).toHaveText('25/08/2026')
    await expect(registerCell('Harbour Bakery', 'balance')).toHaveText('-12.40')
    await expect(registerCell('Payroll Deposit', 'date')).toHaveText('03/09/2026')
    await expect(registerCell('Payroll Deposit', 'balance')).toHaveText('1,487.60')
    await expect(registerCell('City Power', 'date')).toHaveText('14/09/2026')
    await expect(registerCell('City Power', 'balance')).toHaveText('1,401.45')

    await expect(accountTotal('balance')).toHaveText('$2,401.45')
    await expect(sidebarBalance('Checking')).toHaveText('Checking$2,401.45')
  })
})
