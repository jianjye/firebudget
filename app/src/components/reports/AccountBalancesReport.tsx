import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { Chart } from '@/components/ui/Chart'
import { LineChartIcon } from 'lucide-react'
import { useAccountBalanceHistory } from '@/hooks/useReports'
import { useAccounts } from '@/hooks/useAccounts'
import { formatCurrencyCompact } from '@/lib/formatters'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import {
  tw,
  lineAxisPointer,
  areaGradient,
  tooltipTitle,
  tooltipRow,
  ANIMATION_DURATION,
  ANIMATION_EASING,
} from '@/lib/echarts-helpers'

const SPLIT_CHART_HEIGHT = 320

// Color palettes for split asset/liability line charts
const ASSET_LINE_COLORS = [
  tw.emerald[400], tw.cyan[400], tw.sky[400], tw.blue[400], tw.lime[400], tw.emerald[300],
]
const LIABILITY_LINE_COLORS = [
  tw.rose[400], tw.amber[400], tw.red[400], tw.pink[400], tw.rose[300], tw.amber[300],
]

interface AccountBalancesReportProps {
  year: number
  month: number
}

export function AccountBalancesReport({ year, month }: AccountBalancesReportProps) {
  const { accounts, isLoading: accountsLoading } = useAccounts()
  const { currency: ledgerCurrency, numberFormat } = useLedgerFormat()

  // Always fetch ALL accounts for the stacked chart; line chart filters from this
  const { accountHistories: allAccountHistories, dateLabels, isLoading: historyLoading } = useAccountBalanceHistory(
    [],
    12,
    year,
    month
  )

  const formatCurrency = (value: number) => formatCurrencyCompact(value, ledgerCurrency, numberFormat)

  // ── Asset / Liability line charts ──
  const assetHistories = useMemo(
    () => allAccountHistories.filter(a => a.accountType === 'cash' || a.accountType === 'tracking'),
    [allAccountHistories],
  )
  const liabilityHistories = useMemo(
    () => allAccountHistories.filter(a => a.accountType === 'credit' || a.accountType === 'loan'),
    [allAccountHistories],
  )

  // ── Build a line chart option for a group of accounts + total line ──
  const buildGroupChartOption = (
    histories: typeof assetHistories,
    colors: string[],
    totalLabel: string,
    totalColor: string,
  ): EChartsOption => {
    if (dateLabels.length === 0 || histories.length === 0) return {}

    const series: any[] = histories.map((account, i) => {
      const color = colors[i % colors.length]
      return {
        name: account.accountName,
        type: 'line',
        data: dateLabels.map((_, idx) => Math.abs(account.balanceHistory[idx]?.balance || 0)),
        smooth: false,
        symbol: 'circle',
        symbolSize: 4,
        showSymbol: dateLabels.length <= 18,
        lineStyle: { width: 2, color },
        itemStyle: { color },
        emphasis: {
          itemStyle: { borderColor: '#fff', borderWidth: 2, shadowBlur: 8, shadowColor: color },
        },
        animationDuration: ANIMATION_DURATION,
        animationEasing: ANIMATION_EASING,
      }
    })

    // Total line (dashed, bolder)
    const totalData = dateLabels.map((_, idx) => {
      let total = 0
      for (const a of histories) total += Math.abs(a.balanceHistory[idx]?.balance || 0)
      return total
    })
    series.push({
      name: totalLabel,
      type: 'line',
      data: totalData,
      smooth: false,
      symbol: 'circle',
      symbolSize: 5,
      showSymbol: dateLabels.length <= 18,
      lineStyle: { width: 3, color: totalColor, shadowColor: totalColor, shadowBlur: 10, shadowOffsetY: 2 },
      itemStyle: { color: totalColor, borderColor: tw.neutral[900], borderWidth: 2 },
      areaStyle: { color: areaGradient(totalColor, 0.10, 0.01) },
      z: 10,
      animationDuration: ANIMATION_DURATION,
      animationEasing: ANIMATION_EASING,
    })

    return {
      grid: { left: 12, right: 12, top: 36, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'axis',
        ...lineAxisPointer(),
        formatter: (params: any) => {
          const items = Array.isArray(params) ? params : [params]
          if (!items.length) return ''
          let html = tooltipTitle(items[0].name)
          for (const item of items) {
            html += tooltipRow(item.seriesName, formatCurrency(item.value), item.color)
          }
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
        itemGap: 12,
      },
      xAxis: {
        type: 'category',
        data: dateLabels,
        boundaryGap: false,
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatCurrency(v) },
      },
      series,
    }
  }

  const assetsChartOption = useMemo(
    () => buildGroupChartOption(assetHistories, ASSET_LINE_COLORS, 'Total Assets', tw.emerald[600]),
    [assetHistories, dateLabels],
  )
  const liabilitiesChartOption = useMemo(
    () => buildGroupChartOption(liabilityHistories, LIABILITY_LINE_COLORS, 'Total Liabilities', tw.rose[600]),
    [liabilityHistories, dateLabels],
  )

  const isLoading = accountsLoading || historyLoading

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="animate-pulse text-slate-400">Loading account balance history...</div>
      </div>
    )
  }

  if (!accounts || accounts.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-96 text-slate-400">
        <LineChartIcon className="w-16 h-16 mb-4 opacity-50" />
        <p className="text-lg">No accounts available</p>
        <p className="text-sm">Add some accounts to track balance history.</p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Assets & Liabilities — separate line charts */}
      {assetHistories.length > 0 && (
        <div className="bg-slate-800 rounded-xl p-6 border">
          <h3 className="text-lg font-semibold text-slate-100 mb-1">Assets</h3>
          <p className="text-sm text-slate-400 mb-4">Cash and tracking account balances over 12 months</p>
          <Chart option={assetsChartOption} height={SPLIT_CHART_HEIGHT} notMerge />
        </div>
      )}
      {liabilityHistories.length > 0 && (
        <div className="bg-slate-800 rounded-xl p-6 border">
          <h3 className="text-lg font-semibold text-slate-100 mb-1">Liabilities</h3>
          <p className="text-sm text-slate-400 mb-4">Credit and loan account balances over 12 months</p>
          <Chart option={liabilitiesChartOption} height={SPLIT_CHART_HEIGHT} notMerge />
        </div>
      )}

    </div>
  )
}
