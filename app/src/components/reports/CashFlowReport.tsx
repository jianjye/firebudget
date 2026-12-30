import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { Chart } from '@/components/ui/Chart'
import { ArrowLeftRight, TrendingUp, TrendingDown } from 'lucide-react'
import { useCashFlow, useSpendingOverTime, useSpendingByCategory, type DateRange } from '@/hooks/useReports'
import { getTrailingMonthsRange } from '@/lib/dateUtils'
import { formatCurrencyCompact } from '@/lib/formatters'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { FinancialValueDisplay } from '@/components/ui/financial-value-display'
import {
  tw,
  CHART_HEIGHT,
  barAxisPointer,
  tooltipTitle,
  tooltipRow,
  tooltipDivider,
  ANIMATION_DURATION,
  ANIMATION_EASING,
} from '@/lib/echarts-helpers'

interface CashFlowReportProps {
  year: number
  month: number
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const SUNBURST_HEIGHT = 640

// Each group gets a distinct hue family: alternating warm/cool for contrast while staying cohesive.
// amber -> purple -> lime -> sky -> rose -> cyan -> blue -> pink
const GROUP_PALETTES = [
  { base: '#d97706', shades: ['#fbbf24', '#f59e0b', '#d97706', '#b45309', '#92400e', '#fcd34d', '#fde68a', '#78350f'] },
  { base: '#9333ea', shades: ['#c084fc', '#a855f7', '#9333ea', '#7e22ce', '#6b21a8', '#d8b4fe', '#e9d5ff', '#581c87'] },
  { base: '#65a30d', shades: ['#a3e635', '#84cc16', '#65a30d', '#4d7c0f', '#3f6212', '#bef264', '#d9f99d', '#365314'] },
  { base: '#0284c7', shades: ['#38bdf8', '#0ea5e9', '#0284c7', '#0369a1', '#075985', '#7dd3fc', '#bae6fd', '#0c4a6e'] },
  { base: '#e11d48', shades: ['#fb7185', '#f43f5e', '#e11d48', '#be123c', '#9f1239', '#881337', '#fda4af', '#fecdd3'] },
  { base: '#0891b2', shades: ['#22d3ee', '#06b6d4', '#0891b2', '#0e7490', '#155e75', '#67e8f9', '#a5f3fc', '#164e63'] },
  { base: '#2563eb', shades: ['#60a5fa', '#3b82f6', '#2563eb', '#1d4ed8', '#1e40af', '#93c5fd', '#bfdbfe', '#1e3a8a'] },
  { base: '#db2777', shades: ['#f472b6', '#ec4899', '#db2777', '#be185d', '#9d174d', '#f9a8d4', '#fbcfe8', '#831843'] },
]

export function CashFlowReport({ year, month }: CashFlowReportProps) {
  const { months, totalIncome, totalExpenses, isLoading } = useCashFlow(year, month, 12)
  const { months: spendingMonths, totalByCategory, isLoading: heatmapLoading } = useSpendingOverTime(year, month, 12)
  const { currency: ledgerCurrency, numberFormat } = useLedgerFormat()

  // 12-month date range for spending by category
  const dateRange12M = useMemo((): DateRange => ({
    ...getTrailingMonthsRange(year, month, 12),
    year,
    month,
  }), [year, month])

  const { byCategory, byGroup, totalSpending } = useSpendingByCategory(dateRange12M)

  // Prepare chart data
  const chartData = months.map(m => ({
    month: m.monthName,
    fullMonth: `${m.monthName} ${m.year}`,
    income: m.income,
    expenses: m.expenses,
    netFlow: m.netFlow,
    savingsRate: m.savingsRate
  }))

  const formatCurrency = (value: number) => formatCurrencyCompact(value, ledgerCurrency, numberFormat)

  const formatPercent = (value: number) => {
    return `${value.toFixed(0)}%`
  }

  const totalNetFlow = totalIncome - totalExpenses
  const isPositiveNetFlow = totalNetFlow >= 0


  // 12-month range label
  let startMonth12 = month - 11
  let startYear12 = year
  while (startMonth12 < 1) { startMonth12 += 12; startYear12 -= 1 }
  const rangeLabel = `${MONTH_NAMES[startMonth12 - 1]} ${startYear12} — ${MONTH_NAMES[month - 1]} ${year}`

  // ──────────────────────────────────────────────────────────
  // Combined Chart: Income vs Expenses bars + Net Flow line
  // ──────────────────────────────────────────────────────────
  const combinedChartOption = useMemo((): EChartsOption => {
    const incomeData = chartData.map(d => d.income)
    const expensesData = chartData.map(d => -d.expenses) // negative so bars go downward
    const netFlowData = chartData.map(d => d.netFlow)
    const netFlowColor = tw.amber[400]

    // Compute y-axis range — income positive, expenses negative
    const allValues = [...incomeData, ...expensesData, ...netFlowData]
    const dataMin = Math.min(...allValues, 0)
    const dataMax = Math.max(...allValues, 0)
    const range = dataMax - dataMin || 1
    const yMin = Math.floor(dataMin - range * 0.05)
    const yMax = Math.ceil(dataMax + range * 0.1)

    return {
      grid: { left: 12, right: 20, top: 32, bottom: 24, containLabel: true },
      tooltip: {
        trigger: 'axis',
        ...barAxisPointer(),
        formatter: (params: any) => {
          const items = Array.isArray(params) ? params : [params]
          const idx = items[0]?.dataIndex ?? 0
          const d = chartData[idx]
          const nfColor = d.netFlow >= 0 ? tw.emerald[400] : tw.red[400]
          let html = tooltipTitle(d.fullMonth)
          html += tooltipRow('Income', formatCurrency(d.income), tw.emerald[400])
          html += tooltipRow('Expenses', formatCurrency(d.expenses), tw.rose[400])
          html += tooltipDivider()
          html += tooltipRow('Net Flow', `${d.netFlow >= 0 ? '+' : ''}${formatCurrency(d.netFlow)}`, nfColor, nfColor)
          html += tooltipRow('Savings Rate', formatPercent(d.savingsRate), undefined, nfColor)
          return html
        },
      },
      legend: {
        show: true,
        top: 0,
        right: 0,
        textStyle: { color: tw.neutral[400], fontSize: 11 },
        itemWidth: 12,
        itemHeight: 10,
        itemGap: 16,
      },
      xAxis: {
        type: 'category',
        data: chartData.map(d => d.month),
        axisLine: { lineStyle: { color: tw.neutral[700] } },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatCurrency(Math.abs(v)) },
        min: yMin,
        max: yMax,
        splitLine: { lineStyle: { color: tw.neutral[800] } },
      },
      series: [
        {
          name: 'Income',
          type: 'bar',
          data: incomeData,
          itemStyle: {
            color: tw.emerald[500],
            borderRadius: [4, 4, 0, 0],
            borderColor: tw.neutral[900],
            borderWidth: 2,
          },
          barGap: '-100%',
          emphasis: { itemStyle: { borderColor: '#fff', borderWidth: 1 } },
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
        {
          name: 'Expenses',
          type: 'bar',
          data: expensesData,
          itemStyle: {
            color: tw.rose[500],
            borderRadius: [0, 0, 4, 4],
            borderColor: tw.neutral[900],
            borderWidth: 2,
          },
          emphasis: { itemStyle: { borderColor: '#fff', borderWidth: 1 } },
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
        {
          name: 'Net Flow',
          type: 'line',
          data: netFlowData,
          smooth: 0.3,
          symbol: 'circle',
          symbolSize: 6,
          showSymbol: chartData.length <= 8,
          lineStyle: { width: 2.5, color: netFlowColor },
          itemStyle: { color: netFlowColor, borderColor: tw.neutral[900], borderWidth: 2 },
          emphasis: {
            itemStyle: { borderColor: '#fff', borderWidth: 2, shadowBlur: 12, shadowColor: netFlowColor },
          },
          z: 10,
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
      ],
    }
  }, [chartData])

  // ──────────────────────────────────────────────────────────
  // Spending Heatmap (categories x months)
  // ──────────────────────────────────────────────────────────
  const allCategories = useMemo(() => {
    return Array.from(totalByCategory.entries())
      .sort((a, b) => b[1].total - a[1].total)
      .map(([id, info]) => ({ id, name: info.name, total: info.total }))
  }, [totalByCategory])

  const heatmapOption = useMemo((): EChartsOption => {
    if (allCategories.length === 0) return {}

    const monthLabels = spendingMonths.map(m => `${m.monthName} ${m.year}`)
    const currentMonthIdx = spendingMonths.findIndex(m => m.year === year && m.monthNum === month)
    const catLabels = [...allCategories].reverse().map(c => c.name)
    const catIds = [...allCategories].reverse().map(c => c.id)

    const data: [number, number, number][] = []
    let maxVal = 0
    for (let mi = 0; mi < spendingMonths.length; mi++) {
      for (let ci = 0; ci < catIds.length; ci++) {
        const val = spendingMonths[mi].byCategory.get(catIds[ci]) || 0
        data.push([mi, ci, val])
        if (val > maxVal) maxVal = val
      }
    }

    return {
      grid: {
        left: 12,
        right: 12,
        top: 70,
        bottom: 12,
        containLabel: true,
      },
      tooltip: {
        formatter: (params: any) => {
          const [mi, ci, val] = params.data
          const monthLabel = monthLabels[mi]
          const catName = catLabels[ci]
          return tooltipTitle(monthLabel) + tooltipRow(catName, formatCurrency(val))
        },
      },
      xAxis: {
        type: 'category',
        data: monthLabels,
        position: 'top',
        splitArea: { show: true },
        axisLabel: {
          interval: 0,
          formatter: (value: string, index: number) => {
            return index === currentMonthIdx ? `{current|${value}}` : value
          },
          rich: {
            current: {
              color: '#f9fafb',
              fontWeight: 'bold',
            },
          },
        },
      },
      yAxis: {
        type: 'category',
        data: catLabels,
        axisLabel: {
          fontSize: allCategories.length > 15 ? 10 : 12,
          width: 120,
          overflow: 'truncate' as const,
        },
        splitArea: { show: true },
      },
      visualMap: {
        min: 0,
        max: maxVal || 1,
        calculable: false,
        orient: 'horizontal' as const,
        left: 'center',
        top: 0,
        itemWidth: 12,
        itemHeight: 140,
        text: [formatCurrency(maxVal || 0), formatCurrency(0)],
        inRange: {
          color: [
            '#171717',
            '#881337',
            '#9f1239',
            '#be123c',
            '#e11d48',
            '#f43f5e',
            '#fb7185',
            '#fda4af',
          ],
        },
        textStyle: { color: '#a3a3a3', fontSize: 11 },
      },
      series: [
        {
          type: 'heatmap',
          data,
          label: {
            show: true,
            formatter: (p: any) => {
              const val = p.data[2]
              return val > 0 ? formatCurrency(val) : ''
            },
            fontSize: 10,
            color: 'rgba(255, 255, 255, 0.55)',
          },
          markArea: currentMonthIdx >= 0 ? {
            silent: true,
            data: [[
              { xAxis: monthLabels[currentMonthIdx], itemStyle: { color: 'rgba(255, 255, 255, 0.04)' } },
              { xAxis: monthLabels[currentMonthIdx] },
            ]],
          } : undefined,
          emphasis: {
            itemStyle: {
              shadowBlur: 10,
              shadowColor: 'rgba(0, 0, 0, 0.5)',
            },
          },
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
      ],
    }
  }, [spendingMonths, allCategories, year, month])

  // ──────────────────────────────────────────────────────────
  // Sunburst: detailed category breakdown
  // ──────────────────────────────────────────────────────────
  const sunburstOption = useMemo((): EChartsOption => {
    const chartRadius = (SUNBURST_HEIGHT / 2) * 0.6
    const labelRadius = chartRadius * 0.385
    const fullCircumference = 2 * Math.PI * labelRadius

    const children = byGroup.map((g, gi) => {
      const palette = GROUP_PALETTES[gi % GROUP_PALETTES.length]
      const proportion = totalSpending > 0 ? g.amount / totalSpending : 0
      const arcWidth = Math.max(30, Math.floor(fullCircumference * proportion - 10))
      return {
        name: g.groupName,
        itemStyle: { color: palette.base },
        label: { width: arcWidth },
        children: g.categories.map((c, ci) => ({
          name: c.categoryName,
          value: c.amount,
          itemStyle: { color: palette.shades[ci % palette.shades.length] },
        })),
      }
    })

    return {
      tooltip: {
        trigger: 'item',
        formatter: (params: any) => {
          const d = params.data
          const pct = totalSpending > 0 ? ((params.value / totalSpending) * 100).toFixed(1) : '0'
          return tooltipTitle(d.name)
            + tooltipRow('Amount', formatCurrency(params.value as number))
            + tooltipRow('% of Spending', pct + '%')
        },
      },
      series: [
        {
          type: 'sunburst',
          data: children,
          radius: [0, '60%'],
          sort: undefined,
          emphasis: {
            focus: 'ancestor',
          },
          levels: [
            {},
            {
              r0: '25%',
              r: '52%',
              itemStyle: { borderWidth: 2, borderColor: '#171717' },
              label: {
                rotate: 'tangential',
                color: '#e5e5e5',
                fontSize: 12,
                overflow: 'break',
              },
            },
            {
              r0: '52%',
              r: '60%',
              itemStyle: { borderWidth: 1, borderColor: '#171717' },
              label: {
                position: 'outside',
                color: '#a3a3a3',
                fontSize: 11,
                padding: 4,
              },
            },
          ],
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
      ],
    } as EChartsOption
  }, [byGroup, totalSpending])

  const hasHeatmap = allCategories.length > 0 && spendingMonths.length > 0
  const heatmapHeight = Math.max(200, allCategories.length * 28 + 80)
  const hasSpendingData = byCategory.length > 0

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="animate-pulse text-slate-400">Loading cash flow data...</div>
      </div>
    )
  }

  if (totalIncome === 0 && totalExpenses === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-96 text-slate-400">
        <ArrowLeftRight className="w-16 h-16 mb-4 opacity-50" />
        <p className="text-lg">No cash flow data available</p>
        <p className="text-sm">Add income and expenses to see your cash flow analysis.</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Cash Flow Hero Card */}
      <div className={`rounded-xl p-8 border ${
        isPositiveNetFlow
          ? 'bg-gradient-to-br from-emerald-950 to-slate-800 border-emerald-800'
          : 'bg-gradient-to-br from-red-950 to-slate-800 border-red-800'
      }`}>
        <div className="flex items-end justify-between">
          {/* Left: Net Cash Flow */}
          <div>
            <h3 className="text-lg font-semibold text-slate-100 mb-1">Net Cash Flow</h3>
            <FinancialValueDisplay
              value={totalNetFlow}
              className="text-5xl font-bold"
            />
            <div className="text-sm text-slate-400 mt-3">{rangeLabel}</div>
          </div>
          {/* Right: Income & Expenses */}
          <div className="flex flex-col gap-3 text-right">
            <div>
              <div className="flex items-center justify-end gap-1 text-sm text-slate-400 mb-1">
                <TrendingUp className="w-4 h-4 text-emerald-400" />
                Income
              </div>
              <FinancialValueDisplay
                value={totalIncome}
                colorize={false}
                className="text-xl font-semibold text-emerald-400"
              />
            </div>
            <div>
              <div className="flex items-center justify-end gap-1 text-sm text-slate-400 mb-1">
                <TrendingDown className="w-4 h-4 text-red-400" />
                Expenses
              </div>
              <FinancialValueDisplay
                value={-totalExpenses}
                colorize={false}
                className="text-xl font-semibold text-red-400"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Income vs Expenses bar chart + Net Flow line */}
      <div className="bg-slate-800 rounded-xl p-6 border">
        <h3 className="text-lg font-semibold text-slate-100 mb-4">Income vs Expenses</h3>
        <Chart option={combinedChartOption} height={CHART_HEIGHT + 40} />
      </div>

      {/* Spending Heatmap */}
      {hasHeatmap && (
        <div className="bg-slate-800 rounded-xl p-6 border">
          <div className="flex items-baseline justify-between mb-4">
            <h3 className="text-lg font-semibold text-slate-100">Spending Heatmap</h3>
            {heatmapLoading && (
              <span className="text-xs text-slate-400 animate-pulse">Loading...</span>
            )}
          </div>
          <Chart option={heatmapOption} height={heatmapHeight} />
        </div>
      )}

      {/* Sunburst — detailed category breakdown */}
      {hasSpendingData && (
        <div className="bg-slate-800 rounded-xl p-6 border">
          <div className="flex items-baseline justify-between mb-4">
            <h3 className="text-lg font-semibold text-slate-100">Spending Breakdown</h3>
            <span className="text-xs text-slate-400">
              {byGroup.length} groups, {byCategory.length} categories
            </span>
          </div>
          <Chart option={sunburstOption} height={SUNBURST_HEIGHT} />
        </div>
      )}
    </div>
  )
}
