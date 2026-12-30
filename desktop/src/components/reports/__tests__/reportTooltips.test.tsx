import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { EChartsOption } from 'echarts'

// Category, group and account names are user data (including YNAB, CSV and
// backup imports and MCP agents). These tests feed hostile names through each
// report's real option-building code and render the tooltip formatter output
// the way ECharts does (innerHTML).

const HOSTILE = '<img src=x onerror="document.title=\'xss\'">'
const HOSTILE_ESCAPED = '&lt;img src=x onerror=&quot;document.title=&#39;xss&#39;&quot;&gt;'

const charts: EChartsOption[] = []

vi.mock('@/components/ui/Chart', () => ({
  Chart: ({ option }: { option: EChartsOption }) => {
    charts.push(option)
    return null
  },
}))

vi.mock('@/hooks/useLedgerFormat', () => ({
  useLedgerFormat: () => ({
    currency: 'USD',
    currencySymbol: '$',
    minorUnit: 2,
    dateFormat: 'MDY',
    numberFormat: 'comma_dot',
  }),
}))

const reports = vi.hoisted(() => ({
  useCashFlow: vi.fn(),
  useSpendingOverTime: vi.fn(),
  useSpendingByCategory: vi.fn(),
  useNetWorth: vi.fn(),
  useNetWorthHistory: vi.fn(),
  useAccountBalanceHistory: vi.fn(),
}))
vi.mock('@/hooks/useReports', () => reports)

const accountsHook = vi.hoisted(() => ({ useAccounts: vi.fn() }))
vi.mock('@/hooks/useAccounts', () => accountsHook)

import { CashFlowReport } from '../CashFlowReport'
import { NetWorthReport } from '../NetWorthReport'
import { AccountBalancesReport } from '../AccountBalancesReport'

type Formatter = (params: unknown) => string

function tooltipFormatter(option: EChartsOption): Formatter {
  const tooltip = option.tooltip as { formatter?: Formatter } | undefined
  if (typeof tooltip?.formatter !== 'function') throw new Error('chart has no tooltip formatter')
  return tooltip.formatter
}

function expectInert(html: string) {
  expect(html).toContain(HOSTILE_ESCAPED)
  expect(html).not.toContain('<img')
  const root = document.createElement('div')
  root.innerHTML = html
  expect(root.querySelector('img, script, [onerror]')).toBeNull()
  expect(root.textContent).toContain(HOSTILE)
}

beforeEach(() => {
  charts.length = 0
  vi.clearAllMocks()
})

describe('report tooltips with hostile names', () => {
  it('CashFlowReport escapes category and group names in the heatmap and sunburst', () => {
    reports.useCashFlow.mockReturnValue({
      months: [{ month: '2026-04', monthName: 'Apr', year: 2026, monthNum: 4, income: 100, expenses: 40, netFlow: 60, savingsRate: 60 }],
      totalIncome: 100,
      totalExpenses: 40,
      isLoading: false,
    })
    reports.useSpendingOverTime.mockReturnValue({
      months: [{ month: '2026-04', year: 2026, monthNum: 4, monthName: 'Apr', total: 40, byCategory: new Map([['cat-1', 40]]) }],
      totalByCategory: new Map([['cat-1', { name: HOSTILE, total: 40 }]]),
      isLoading: false,
    })
    const category = { categoryId: 'cat-1', categoryName: HOSTILE, groupId: 'grp-1', groupName: HOSTILE, amount: 40, transactionCount: 1, color: '#fff' }
    reports.useSpendingByCategory.mockReturnValue({
      byCategory: [category],
      byGroup: [{ groupId: 'grp-1', groupName: HOSTILE, amount: 40, categories: [category], color: '#fff' }],
      totalSpending: 40,
    })

    render(<CashFlowReport year={2026} month={4} />)
    expect(charts).toHaveLength(3)
    const [combined, heatmap, sunburst] = charts

    const combinedHtml = tooltipFormatter(combined)([{ dataIndex: 0 }])
    expect(combinedHtml).toContain('Net Flow')
    expect(combinedHtml).not.toContain('<img')

    expectInert(tooltipFormatter(heatmap)({ data: [0, 0, 40] }))

    const groupNode = (sunburst.series as Array<{ data: Array<{ name: string; children: Array<{ name: string; value: number }> }> }>)[0].data[0]
    expectInert(tooltipFormatter(sunburst)({ data: groupNode, value: 40 }))
    expectInert(tooltipFormatter(sunburst)({ data: groupNode.children[0], value: 40 }))
  })

  it('NetWorthReport escapes account names in the donut tooltips', () => {
    reports.useNetWorth.mockReturnValue({
      totalAssets: 500,
      totalLiabilities: 200,
      netWorth: 300,
      accountBreakdown: [
        { id: 'a-1', name: HOSTILE, type: 'cash', balance: 500 },
        { id: 'a-2', name: HOSTILE, type: 'credit', balance: -200 },
      ],
      isLoading: false,
    })
    reports.useNetWorthHistory.mockReturnValue({
      history: [{ label: 'Apr 2026', assets: 500, liabilities: 200, netWorth: 300 }],
      isLoading: false,
    })

    render(<NetWorthReport year={2026} month={4} />)
    const donuts = charts.filter((option) => (option.series as Array<{ type: string }>)[0]?.type === 'pie')
    expect(donuts).toHaveLength(2)
    for (const donut of donuts) {
      const slice = (donut.series as Array<{ data: unknown[] }>)[0].data[0]
      expectInert(tooltipFormatter(donut)({ data: slice }))
    }
  })

  it('AccountBalancesReport escapes account names used as series names', () => {
    accountsHook.useAccounts.mockReturnValue({ accounts: [{ id: 'a-1' }, { id: 'a-2' }], isLoading: false })
    reports.useAccountBalanceHistory.mockReturnValue({
      accountHistories: [
        { accountId: 'a-1', accountName: HOSTILE, accountType: 'cash', balanceHistory: [{ balance: 500 }] },
        { accountId: 'a-2', accountName: HOSTILE, accountType: 'loan', balanceHistory: [{ balance: -200 }] },
      ],
      dateLabels: ['Apr 2026'],
      isLoading: false,
    })

    render(<AccountBalancesReport year={2026} month={4} />)
    expect(charts).toHaveLength(2)
    for (const option of charts) {
      // Axis-trigger params as ECharts builds them: one entry per series.
      const params = (option.series as Array<{ name: string; data: number[]; itemStyle: { color: string } }>).map((series) => ({
        name: 'Apr 2026',
        seriesName: series.name,
        value: series.data[0],
        color: series.itemStyle.color,
      }))
      const html = tooltipFormatter(option)(params)
      expectInert(html)
      expect(html).toContain('border-radius:50%;background:#')
    }
  })
})
