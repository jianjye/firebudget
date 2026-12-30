import { Key, type ChainablePromiseElement } from 'webdriverio'

// Shared steps for the e2e specs. Select by visible text, labels and aria
// attributes only; components carry no test ids.

export function button(text: string) {
  return $(`//button[normalize-space(.)="${text}"]`)
}

export async function click(text: string) {
  const target = button(text)
  await target.waitForClickable()
  await target.click()
}

// For buttons that also render a shortcut hint, e.g. "Add Transaction ⌘N".
export async function clickStartingWith(text: string) {
  const target = $(`//button[starts-with(normalize-space(.), "${text}")]`)
  await target.waitForClickable()
  await target.click()
}

export async function chooseOption(text: string) {
  const option = $(`//*[@role="option"][normalize-space(.)="${text}"]`)
  await option.waitForDisplayed()
  await option.click()
}

// --- Budgets --------------------------------------------------------------

export async function createBudget(name: string, options: { dateFormat?: string, setup?: 'template' | 'ynab' } = {}) {
  await click('New Budget')

  const nameInput = $('#new-ledger-name')
  await nameInput.waitForDisplayed()
  await nameInput.setValue(name)

  if (options.dateFormat) {
    await $('#new-ledger-date-format').click()
    await $(`//*[@role="option"][contains(., "${options.dateFormat}")]`).click()
    await expect($('#new-ledger-date-format')).toHaveText(expect.stringContaining(options.dateFormat))
  }

  await click('Continue')
  const setupLabel = options.setup === 'ynab' ? 'Import from YNAB' : 'Start with a template'
  await $(`//button[contains(., "${setupLabel}")]`).click()
}

// --- Accounts -------------------------------------------------------------

// Sidebar rows read "<name><balance>"; assert the whole text so "$14,325.95"
// can't pass for "$4,325.95".
export function sidebarBalance(accountName: string) {
  return $(`//button[@aria-label="Account menu: ${accountName}"]/preceding-sibling::button`)
}

export async function createAccount(name: string, type: 'Cash' | 'Credit', openingBalance: string) {
  await click('Add Account')
  await $('[aria-label="Account Name"]').setValue(name)
  await $(`//button[@aria-pressed][.//div[normalize-space(.)="${type}"]]`).click()
  await $('[aria-label="Opening Balance"]').setValue(openingBalance)
  await click('Create')
  await sidebarBalance(name).waitForDisplayed()
}

export async function openAccount(name: string) {
  await sidebarBalance(name).click()
  await expect($(`//h1[normalize-space(.)="${name}"]`)).toBeDisplayed()
}

// Account header: "Cleared + Uncleared = Balance".
const SUMMARY = { cleared: 4, uncleared: 5, balance: 6 } as const

export function accountTotal(part: keyof typeof SUMMARY) {
  return $(`//p[normalize-space(.)="Cleared"]/parent::div/p[${SUMMARY[part]}]`)
}

// --- Register -------------------------------------------------------------

// Account-view register columns: select, date, payee, category, memo, out, in,
// balance, cleared.
const COLUMN = { select: 1, date: 2, payee: 3, category: 4, memo: 5, outflow: 6, inflow: 7, balance: 8, cleared: 9 } as const

export function registerRow(payee: string) {
  return $(`//div[@role="row"][div[@role="cell"][${COLUMN.payee}][normalize-space(.)="${payee}"]]`)
}

export function registerCell(payee: string, column: keyof typeof COLUMN) {
  return registerRow(payee).$(`./div[@role="cell"][${COLUMN[column]}]`)
}

export function registerPayees() {
  return $$(`//div[@role="row"]/div[@role="cell"][${COLUMN.payee}]`).map((cell) => cell.getText())
}

interface TransactionInput {
  date?: string
  payee?: string
  transferTo?: string
  category?: string
  outflow?: string
  inflow?: string
}

// Fills the open edit row (new or existing) and saves it.
export async function fillTransaction(input: TransactionInput) {
  if (input.date) {
    const date = $('input[aria-label="Date"]')
    await date.clearValue()
    await date.setValue(input.date)
  }

  const payee = $('input[placeholder="Type name or select transfer below"]')
  if (input.transferTo) {
    await payee.click()
    await $('//button[@role="option"][normalize-space(.)="Transfer to account"]').click()
    await $(`//*[@aria-label="Transfer to account"]//button[normalize-space(.)="${input.transferTo}"]`).click()
    // The row re-renders as a transfer; typing before that settles gets lost.
    await expect(payee).toHaveValue(`Transfer: ${input.transferTo}`)
    await expect($('//div[@role="row"]//*[normalize-space(.)="Account Activity: Transfer"]')).toBeDisplayed()
  } else if (input.payee) {
    await payee.clearValue()
    await payee.setValue(input.payee)
    await browser.keys('Tab')
  }

  if (input.category) {
    const combobox = $('//div[@role="row"]//button[@role="combobox"]')
    if ((await combobox.getAttribute('aria-expanded')) !== 'true') {
      await combobox.click()
    }
    await chooseOption(input.category)
  }
  if (input.outflow) await setAmount('Outflow', input.outflow)
  if (input.inflow) await setAmount('Inflow', input.inflow)

  await $('button[aria-label="Save"]').click()
  await $('button[aria-label="Save"]').waitForDisplayed({ reverse: true })
}

async function setAmount(label: 'Outflow' | 'Inflow', value: string) {
  await replaceValue($(`input[aria-label="${label}"]`), value)
}

// Money inputs are controlled and group thousands as you type ("1,000").
// Erase and type like a user; clearValue() can race the controlled input and
// leave old digits behind.
async function replaceValue(input: ChainablePromiseElement, value: string) {
  const kept = async () => (await input.getValue()).replace(/,/g, '') === value
  for (let attempt = 0; attempt < 3 && !(await kept()); attempt += 1) {
    await input.click()
    await browser.keys([Key.End, ...Array((await input.getValue()).length).fill(Key.Backspace)])
    await browser.keys(value)
    await browser.waitUntil(kept, { timeout: 2_000 }).catch(() => {})
  }
  if (!(await kept())) throw new Error(`Input did not keep ${value}`)
}

export async function addTransaction(input: TransactionInput) {
  await clickStartingWith('Add Transaction')
  await $('input[aria-label="Date"]').waitForDisplayed()
  await fillTransaction(input)
}

// --- Budget screen --------------------------------------------------------

export async function openBudget() {
  await $('//nav/a[@href="/budget"]').click()
  await click('1 Month')
}

// "OCT 2026", as the budget column header shows it.
export function monthLabel(date: Date) {
  return `${date.toLocaleString('en-US', { month: 'short' }).toUpperCase()} ${date.getFullYear()}`
}

export function readyToAssign(month: string) {
  return $(`//div[@role="columnheader"][.//span[normalize-space(.)="${month}"]]//div[normalize-space(.)="Available to Budget"]/preceding-sibling::span`)
}

// Each category row has one cell per visible month (1 with "1 Month", 3 with
// "3 Months", left to right), holding budgeted, outflows and balance (Available).
const BUDGET_PART = { budgeted: 1, outflows: 2, available: 3 } as const

export function categoryAmount(category: string, part: keyof typeof BUDGET_PART, monthColumn = 1) {
  return $(`//div[@role="row"][div[@role="cell"][1][normalize-space(.)="${category}"]]/div[@role="cell"][${monthColumn + 1}]/div/div/div[${BUDGET_PART[part]}]`)
}

export async function assign(category: string, amount: string) {
  await categoryAmount(category, 'budgeted').$('button').click()
  const input = categoryAmount(category, 'budgeted').$('input')
  await input.waitForDisplayed()
  await replaceValue(input, amount)
  await browser.keys('Enter')
  await input.waitForDisplayed({ reverse: true })
}

const PREVIOUS_MONTH = '//button[@aria-label="Previous month"]'
const NEXT_MONTH = '//button[@aria-label="Next month"]'
// The button between the arrows, which shows the month and opens the month picker.
const SHOWN_MONTH = `${PREVIOUS_MONTH}/following-sibling::button[1]`

// Steps the budget's month picker until it shows the month of `date`.
export async function goToMonth(date: Date) {
  const target = date.getFullYear() * 12 + date.getMonth()
  for (let step = 0; step < 24; step += 1) {
    const shownLabel = await $(SHOWN_MONTH).getText() // "Oct 2026"
    const shownDate = new Date(`${shownLabel.replace(' ', ' 1, ')}`)
    const shown = shownDate.getFullYear() * 12 + shownDate.getMonth()
    if (shown === target) return
    await $(target < shown ? PREVIOUS_MONTH : NEXT_MONTH).click()
    await expect($(SHOWN_MONTH)).not.toHaveText(shownLabel)
  }
  throw new Error(`Could not navigate the budget to ${monthLabel(date)}`)
}

// Month header totals across all categories.
export function monthTotal(month: string, part: 'Budgeted' | 'Outflows') {
  return $(`//div[@role="columnheader"][.//span[normalize-space(.)="${month}"]]//div[div[1][normalize-space(.)="${part}"]]/div[2]`)
}

// "09/10/2026" for the ledger's default MM/DD/YYYY format.
export function usDate(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`
}
