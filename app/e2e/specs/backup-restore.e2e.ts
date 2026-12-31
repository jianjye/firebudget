// Backup and restore round-trip. A full data backup taken at $960.00 survives
// a later change: restoring it replaces the database, reloads the app, and the
// later transaction is gone.
import {
  addTransaction,
  click,
  clickStartingWith,
  createAccount,
  createBudget,
  openAccount,
  registerCell,
  registerRow,
  sidebarBalance,
} from '../helpers'

const BUDGET = 'E2E Backup Restore'

async function openAppSettings() {
  // Radix menus open on pointerdown, which WebDriver clicks don't send here;
  // the keyboard path is the one assistive tech uses anyway.
  await $(`//button[@aria-haspopup="menu"][.//span[normalize-space(.)="${BUDGET}"]]`).click()
  await browser.keys('ArrowDown')
  await $('//*[@role="menuitem"][normalize-space(.)="App Settings"]').click()
  await expect($('//h1[normalize-space(.)="App Settings"]')).toBeDisplayed()
  await click('Backups & Data')
}

async function openBudgetFromList() {
  // "Continue" on the last-opened card, "Open" once the app state is cleared.
  await $(`//h3[normalize-space(.)="${BUDGET}"]/ancestor::div[.//button][1]//button[normalize-space(.)="Continue" or normalize-space(.)="Open"]`).click()
  // Wait for the Budget page to render before the next step clicks around.
  await $('//h1[normalize-space(.)="Budget"]').waitForDisplayed()
  await sidebarBalance('Checking').waitForDisplayed()
}

describe('Backup and restore', () => {
  it('restores the database to the backed-up balances', async () => {
    await createBudget(BUDGET)
    await createAccount('Checking', 'Cash', '1000')
    await openAccount('Checking')
    await addTransaction({ payee: 'Corner Market', category: 'Groceries', outflow: '40' })
    await expect(sidebarBalance('Checking')).toHaveText('Checking$960.00')

    await openAppSettings()
    await expect($('//*[normalize-space(.)="No backups found yet."]')).toBeDisplayed()
    await click('Full data backup')
    await expect($$('//button[normalize-space(.)="Restore"]')).toBeElementsArrayOfSize(1)

    await clickStartingWith('Back to Budgets')
    // The budget card's counts reflect the account and rows just added.
    await expect($('//span[normalize-space(.)="1 account"]')).toBeDisplayed()
    await expect($('//span[normalize-space(.)="2 transactions"]')).toBeDisplayed()
    await openBudgetFromList()
    await openAccount('Checking')
    await addTransaction({ payee: 'Fuel Stop', category: 'Transportation', outflow: '60' })
    await expect(sidebarBalance('Checking')).toHaveText('Checking$900.00')

    await openAppSettings()
    await click('Restore')
    // The app reloads the window after a restore; a marker on the old window
    // tells us when the reload has happened.
    await browser.execute(() => { (window as unknown as { e2eBeforeRestore: boolean }).e2eBeforeRestore = true })
    await click('Restore backup')
    await browser.waitUntil(
      () => browser.execute(() => !(window as unknown as { e2eBeforeRestore?: boolean }).e2eBeforeRestore),
      { timeoutMsg: 'The app did not reload after restoring.' },
    )

    await clickStartingWith('Back to Budgets')
    await openBudgetFromList()
    await expect(sidebarBalance('Checking')).toHaveText('Checking$960.00')
    await openAccount('Checking')
    await expect(registerCell('Corner Market', 'balance')).toHaveText('960.00')
    await expect(registerRow('Fuel Stop')).not.toBeExisting()
  })
})
