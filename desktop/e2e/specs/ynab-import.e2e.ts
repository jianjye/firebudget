// @e2e-file-picks fixtures/ynab/Plan.tsv fixtures/ynab/Register.tsv
// Creates a DMY budget and imports the fictional YNAB fixtures through the real
// wizard. The Codex Test file picker answers the two file dialogs with the
// files queued above (see e2e/wdio.conf.ts).

const BUDGET_NAME = 'E2E YNAB Import'

function button(text: string) {
  return $(`//button[normalize-space(.)="${text}"]`)
}

async function click(text: string) {
  const target = await button(text)
  await target.waitForClickable()
  await target.click()
}

function sidebarBalance(accountName: string) {
  return $(`//button[@aria-label="Account menu: ${accountName}"]/preceding-sibling::button`)
}

describe('YNAB import', () => {
  it('imports the TSV export into a new DMY budget', async () => {
    await click('New Budget')

    const name = await $('#new-ledger-name')
    await name.waitForDisplayed()
    await name.setValue(BUDGET_NAME)

    await $('#new-ledger-date-format').click()
    const dmy = await $('//*[@role="option"][contains(., "DD/MM/YYYY")]')
    await dmy.waitForDisplayed()
    await dmy.click()
    await expect($('#new-ledger-date-format')).toHaveText(expect.stringContaining('DD/MM/YYYY'))

    await click('Continue')
    await (await $('//button[contains(., "Import from YNAB")]')).click()

    await expect($('h1=Import from YNAB')).toBeDisplayed()
    await (await $('//button[contains(., "Contains your categories and budgets")]')).click()
    await expect($('//button[contains(., "Plan.tsv")]')).toBeDisplayed()
    await (await $('//button[contains(., "Contains your transactions")]')).click()
    await expect($('//button[contains(., "Register.tsv")]')).toBeDisplayed()

    await click('Parse Files')
    await click('Continue') // parse summary
    await click('Continue') // categories
    await click('Continue') // accounts
    await click('Start Import')

    const goToBudget = await $(`//button[contains(., "Go to ${BUDGET_NAME}")]`)
    await goToBudget.waitForClickable({ timeout: 60_000 })
    await goToBudget.click()

    // Sidebar rows read "<name><balance>"; exact text so "$14,325.95" can't pass.
    await expect(sidebarBalance('Checking')).toHaveText('Checking$4,325.95')
    await expect(sidebarBalance('Savings')).toHaveText('Savings$10,500.00')
    await expect(sidebarBalance('Visa Card')).toHaveText('Visa Card-$1,012.35')
  })
})
