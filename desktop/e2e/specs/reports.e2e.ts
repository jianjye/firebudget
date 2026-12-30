// Reports with a hostile account name. ECharts writes tooltip HTML with
// innerHTML, so names must reach it escaped (src/lib/echarts-helpers.ts).
// The e2e build runs without the Content Security Policy (docs/e2e-testing.md),
// so this spec checks escaping only.
import { addTransaction, click, createAccount, createBudget, openAccount } from '../helpers'

// No double quotes: the e2e helpers put account names in XPath string literals.
const HOSTILE = `<img src=x onerror=document.title='fb-xss'>`

// The tooltip is a div ECharts adds next to the chart canvas.
function chartTooltip(chartHeading: string, text: string) {
  return $(`//h3[normalize-space(.)="${chartHeading}"]/following::div[@_echarts_instance_][1]//div[contains(., "${text}")][not(.//div[contains(., "${text}")])]`)
}

async function hoverChart(chartHeading: string) {
  const canvas = $(`//h3[normalize-space(.)="${chartHeading}"]/following::div[@_echarts_instance_][1]//canvas`)
  await canvas.waitForDisplayed()
  await canvas.scrollIntoView({ block: 'center' })
  await canvas.moveTo()
}

describe('Reports', () => {
  it('shows a hostile account name as text in chart tooltips', async () => {
    await createBudget('E2E Reports')
    await createAccount(HOSTILE, 'Cash', '2500')
    await openAccount(HOSTILE)
    await addTransaction({ payee: 'Payroll', category: 'Available to Budget', inflow: '1000' })
    await addTransaction({ payee: 'Corner Market', category: 'Groceries', outflow: '40' })

    const title = await browser.getTitle()
    await $('//nav/a[@href="/reports"]').click()

    // Cash Flow (the default tab): axis tooltip with coloured values.
    await hoverChart('Income vs Expenses')
    await expect(chartTooltip('Income vs Expenses', 'Net Flow')).toBeDisplayed()

    await click('Account History')
    await hoverChart('Assets')
    const tooltip = chartTooltip('Assets', 'Total Assets').$('..')
    await expect(tooltip).toBeDisplayed()
    await expect(tooltip).toHaveText(expect.stringContaining(HOSTILE))
    await expect(tooltip.$('img')).not.toBeExisting()
    expect(await browser.getTitle()).toBe(title)
  })
})
