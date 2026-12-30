import { useState, useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { Button } from '@/components/ui/button'
import { Chart } from '@/components/ui/Chart'
import { Wallet, TrendingUp, TrendingDown, Landmark, CreditCard } from 'lucide-react'
import { useNetWorth, useNetWorthHistory } from '@/hooks/useReports'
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
  MONO_FONT_FAMILY,
} from '@/lib/echarts-helpers'

type MonthRange = 12 | 36 | 60

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// Shade palettes per account type — maximally distinct colors for each account in a donut
const ASSET_SHADES = [
  tw.emerald[500], tw.emerald[300], tw.cyan[400], tw.sky[500], tw.blue[400],
  tw.purple[400], tw.emerald[700], tw.cyan[600], tw.sky[300], tw.blue[600],
  tw.purple[300], tw.cyan[300],
]
const LIABILITY_SHADES = [
  tw.rose[400], tw.red[500], tw.pink[400], tw.amber[400],
  tw.rose[600], tw.red[300], tw.pink[600], tw.amber[600],
  tw.rose[300], tw.red[600], tw.pink[300], tw.amber[300],
]
const DONUT_HEIGHT = 400

interface NetWorthReportProps {
  year: number
  month: number
}

export function NetWorthReport({ year, month }: NetWorthReportProps) {
  const [monthRange, setMonthRange] = useState<MonthRange>(12)

  const {
    totalAssets,
    totalLiabilities,
    netWorth,
    accountBreakdown,
    isLoading
  } = useNetWorth()

  // Always fetch 60 months (5Y) ending at the selected month; chart slices from this
  const {
    history: fullHistory,
    isLoading: historyLoading
  } = useNetWorthHistory(60, year, month)

  // Slice history for the chart based on selected range
  const chartHistory = useMemo(() => {
    if (!fullHistory || fullHistory.length === 0) return []
    return fullHistory.slice(-monthRange)
  }, [fullHistory, monthRange])

  // Find the selected month's data from history, fall back to current
  const selectedMonthLabel = `${MONTH_NAMES[month - 1]} ${year}`
  const selectedPoint = useMemo(() => {
    if (!fullHistory || fullHistory.length === 0) return null
    return fullHistory.find(p => p.label === selectedMonthLabel) ?? null
  }, [fullHistory, selectedMonthLabel])

  // Use selected month data if available, otherwise current
  const displayAssets = selectedPoint?.assets ?? totalAssets
  const displayLiabilities = selectedPoint?.liabilities ?? totalLiabilities
  const displayNetWorth = selectedPoint?.netWorth ?? netWorth

  const { currency: ledgerCurrency, numberFormat } = useLedgerFormat()

  const formatCurrency = (value: number) => formatCurrencyCompact(value, ledgerCurrency, numberFormat)

  // ── Net Worth Over Time — asset/liability bars + net worth line ──
  const chartOption = useMemo((): EChartsOption => {
    if (!chartHistory || chartHistory.length === 0) return {}

    const assetsData = chartHistory.map(p => p.assets)
    const liabilitiesData = chartHistory.map(p => -p.liabilities) // negative so bars go downward
    const nwData = chartHistory.map(p => p.netWorth)

    // Compute y-axis range — assets positive, liabilities negative
    const allValues = [...assetsData, ...liabilitiesData, ...nwData]
    const dataMin = Math.min(...allValues, 0)
    const dataMax = Math.max(...allValues, 0)
    const range = dataMax - dataMin || 1
    const yMin = Math.floor(dataMin - range * 0.05)
    const yMax = Math.ceil(dataMax + range * 0.1)

    const nwLineColor = tw.amber[400]

    return {
      grid: { left: 12, right: 20, top: 32, bottom: 24, containLabel: true },
      legend: {
        show: true,
        top: 0,
        right: 0,
        textStyle: { color: tw.neutral[400], fontSize: 11 },
        itemWidth: 12,
        itemHeight: 10,
        itemGap: 16,
      },
      tooltip: {
        trigger: 'axis',
        ...barAxisPointer(),
        formatter: (params: any) => {
          const items = Array.isArray(params) ? params : [params]
          if (!items.length) return ''
          const idx = items[0].dataIndex
          const point = chartHistory[idx]
          if (!point) return ''
          const nwColor = point.netWorth >= 0 ? tw.emerald[400] : tw.red[400]
          let html = tooltipTitle(point.label)
          html += tooltipRow('Assets', formatCurrency(point.assets), tw.emerald[400])
          html += tooltipRow('Liabilities', formatCurrency(point.liabilities), tw.rose[400])
          html += tooltipDivider()
          html += tooltipRow('Net Worth', formatCurrency(point.netWorth), nwColor)
          return html
        },
      },
      xAxis: {
        type: 'category',
        data: chartHistory.map(p => p.label),
        axisLine: { lineStyle: { color: tw.neutral[700] } },
        axisTick: { show: false },
        axisLabel: {
          rotate: chartHistory.length > 18 ? 45 : 0,
          interval: chartHistory.length > 24 ? Math.floor(chartHistory.length / 12) - 1 : 0,
          fontSize: chartHistory.length > 18 ? 10 : 12,
        },
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatCurrency(v) },
        min: yMin,
        max: yMax,
        splitLine: { lineStyle: { color: tw.neutral[800] } },
      },
      series: [
        // Assets bars — flat emerald
        {
          name: 'Assets',
          type: 'bar',
          data: assetsData,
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
        // Liabilities bars — flat rose, downward from zero
        {
          name: 'Liabilities',
          type: 'bar',
          data: liabilitiesData,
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
        // Net worth line overlay
        {
          name: 'Net Worth',
          type: 'line',
          data: nwData,
          smooth: 0.3,
          symbol: 'circle',
          symbolSize: 6,
          showSymbol: chartHistory.length <= 18,
          lineStyle: { width: 2.5, color: nwLineColor },
          itemStyle: { color: nwLineColor, borderColor: tw.neutral[900], borderWidth: 2 },
          emphasis: {
            itemStyle: { borderColor: '#fff', borderWidth: 2, shadowBlur: 12, shadowColor: nwLineColor },
          },
          z: 10,
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
      ],
    }
  }, [chartHistory])

  // ── Side-by-side donuts — Assets & Liabilities by individual account ──
  const buildDonutOption = (
    accts: typeof accountBreakdown,
    total: number,
    centerLabel: string,
    centerColor: string,
    shades: string[],
  ): EChartsOption => {
    const MIN_VISUAL_PCT = 0.01
    const nonZeroAccts = accts.filter(a => Math.abs(a.balance) > 0.01)
    const displayAccts = nonZeroAccts.length > 0 ? nonZeroAccts : accts
    const absTotal = displayAccts.reduce((sum, a) => sum + Math.abs(a.balance), 0) || 0.01

    const data = displayAccts.map((acct, i) => {
      const absVal = Math.abs(acct.balance)
      return {
        name: acct.name,
        value: Math.max(absVal, absTotal * MIN_VISUAL_PCT),
        realValue: acct.balance,
        itemStyle: {
          color: shades[i % shades.length],
        },
      }
    })

    return {
      graphic: [
        {
          type: 'text',
          left: 'center',
          top: '40%',
          style: {
            text: formatCurrency(total),
            fill: centerColor,
            fontSize: 20,
            fontWeight: 700,
            fontFamily: MONO_FONT_FAMILY,
            align: 'center',
          },
        },
        {
          type: 'text',
          left: 'center',
          top: '48%',
          style: {
            text: centerLabel,
            fill: tw.neutral[500],
            fontSize: 12,
            align: 'center',
          },
        },
      ],
      tooltip: {
        trigger: 'item',
        formatter: (params: any) => {
          const d = params.data
          const pct = absTotal > 0 ? ((Math.abs(d.realValue) / absTotal) * 100).toFixed(1) : '0'
          return tooltipTitle(d.name)
            + tooltipRow('Balance', formatCurrency(d.realValue))
            + tooltipRow('Share', pct + '%')
        },
      },
      legend: {
        show: true,
        bottom: 0,
        left: 'center',
        orient: 'horizontal',
        textStyle: { color: tw.neutral[400], fontSize: 11 },
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 12,
        formatter: (name: string) => {
          const item = data.find(d => d.name === name)
          return item ? `${name}  ${formatCurrency(item.realValue)}` : name
        },
      },
      series: [
        {
          type: 'pie',
          radius: ['40%', '62%'],
          center: ['50%', '44%'],
          startAngle: 30,
          padAngle: 2,
          itemStyle: { borderRadius: 6 },
          label: { show: false },
          labelLine: { show: false },
          data,
          emphasis: {
            scaleSize: 6,
            itemStyle: { shadowBlur: 20, shadowColor: 'rgba(0,0,0,0.3)' },
          },
          animationDuration: ANIMATION_DURATION,
          animationEasing: ANIMATION_EASING,
        },
      ],
    }
  }

  const assetAccounts = accountBreakdown.filter(a => a.type === 'cash' || a.type === 'tracking')
  const liabilityAccounts = accountBreakdown.filter(a => a.type === 'credit' || a.type === 'loan')

  const assetsDonutOption = useMemo(
    () => buildDonutOption(assetAccounts, displayAssets, 'Assets', tw.emerald[400], ASSET_SHADES),
    [assetAccounts, displayAssets],
  )
  const liabilitiesDonutOption = useMemo(
    () => buildDonutOption(liabilityAccounts, -displayLiabilities, 'Liabilities', tw.red[400], LIABILITY_SHADES),
    [liabilityAccounts, displayLiabilities],
  )

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-96">
        <div className="animate-pulse text-slate-400">Loading net worth data...</div>
      </div>
    )
  }

  if (accountBreakdown.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-96 text-slate-400">
        <Wallet className="w-16 h-16 mb-4 opacity-50" />
        <p className="text-lg">No account data available</p>
        <p className="text-sm">Add some accounts to see your net worth breakdown.</p>
      </div>
    )
  }

  // Period changes: always relative to the latest (last) point in history
  const periodChange = useMemo(() => {
    if (!fullHistory || fullHistory.length < 2) return null
    const latestIdx = fullHistory.length - 1
    const latest = fullHistory[latestIdx]

    let yoy: { change: number; pct: number } | null = null
    if (latestIdx >= 12) {
      const priorPoint = fullHistory[latestIdx - 12]
      const change = latest.netWorth - priorPoint.netWorth
      const pct = priorPoint.netWorth !== 0 ? (change / Math.abs(priorPoint.netWorth)) * 100 : 0
      yoy = { change, pct }
    }

    let mom: { change: number; pct: number } | null = null
    if (latestIdx >= 1) {
      const priorPoint = fullHistory[latestIdx - 1]
      const change = latest.netWorth - priorPoint.netWorth
      const pct = priorPoint.netWorth !== 0 ? (change / Math.abs(priorPoint.netWorth)) * 100 : 0
      mom = { change, pct }
    }

    if (!yoy && !mom) return null
    return { yoy, mom }
  }, [fullHistory])

  return (
    <div className="space-y-6">
      {/* Net Worth Hero Card */}
      <div className={`rounded-xl p-8 border ${
        displayNetWorth >= 0
          ? 'bg-gradient-to-br from-emerald-950 to-slate-800 border-emerald-800'
          : 'bg-gradient-to-br from-red-950 to-slate-800 border-red-800'
      }`}>
        <div className="flex items-end justify-between">
          {/* Left: Net worth + YoY change */}
          <div>
            <h3 className="text-lg font-semibold text-slate-100 mb-1">Net Worth</h3>
            <FinancialValueDisplay
              value={displayNetWorth}
              className="text-5xl font-bold"
            />
            {periodChange ? (
              <div className="flex items-center gap-5 mt-3">
                {periodChange.mom && (
                  <div>
                    <div className="text-xs text-slate-400 mb-0.5">vs last month</div>
                    <div className={`flex items-center gap-1 text-sm font-medium ${
                      periodChange.mom.change >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}>
                      {periodChange.mom.change >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                      {periodChange.mom.change >= 0 ? '+' : ''}{formatCurrency(periodChange.mom.change)}
                    </div>
                  </div>
                )}
                {periodChange.yoy && (
                  <div className="border-l border-slate-700 pl-5">
                    <div className="text-xs text-slate-400 mb-0.5">vs last year</div>
                    <div className={`flex items-center gap-1 text-sm font-medium ${
                      periodChange.yoy.change >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}>
                      {periodChange.yoy.change >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                      {periodChange.yoy.change >= 0 ? '+' : ''}{formatCurrency(periodChange.yoy.change)}
                      <span className="text-slate-400 text-xs font-normal">
                        ({periodChange.yoy.pct >= 0 ? '+' : ''}{periodChange.yoy.pct.toFixed(1)}%)
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="mt-3 text-sm text-slate-400">Not enough history for trend data</p>
            )}
          </div>
          {/* Right: Assets & Liabilities */}
          <div className="flex flex-col gap-3 text-right">
            <div>
              <div className="flex items-center justify-end gap-1 text-sm text-slate-400 mb-1">
                <Landmark className="w-4 h-4 text-emerald-400" />
                Assets
              </div>
              <FinancialValueDisplay
                value={displayAssets}
                colorize={false}
                className="text-xl font-semibold text-emerald-400"
              />
            </div>
            <div>
              <div className="flex items-center justify-end gap-1 text-sm text-slate-400 mb-1">
                <CreditCard className="w-4 h-4 text-red-400" />
                Liabilities
              </div>
              <FinancialValueDisplay
                value={-displayLiabilities}
                colorize={false}
                className="text-xl font-semibold text-red-400"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Net Worth Over Time */}
      <div className="bg-slate-800 rounded-xl p-6 border">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-slate-100">Net Worth Over Time</h3>
          <div className="flex gap-0.5 rounded-lg bg-slate-800 p-1">
            {([12, 36, 60] as MonthRange[]).map((range) => (
              <Button
                key={range}
                variant={monthRange === range ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setMonthRange(range)}
                className={`h-7 px-3 text-xs font-medium ${
                  monthRange === range
                    ? 'bg-purple-700 text-white'
                    : 'text-slate-300 hover:text-slate-200 hover:bg-slate-700'
                }`}
              >
                {range / 12}Y
              </Button>
            ))}
          </div>
        </div>
        {historyLoading ? (
          <div className="flex items-center justify-center" style={{ height: CHART_HEIGHT }}>
            <div className="animate-pulse text-slate-400">Loading history...</div>
          </div>
        ) : (
          <Chart option={chartOption} height={CHART_HEIGHT} />
        )}
      </div>

      {/* Assets & Liabilities by Individual Account */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-slate-800 rounded-xl p-6 border">
          <h3 className="text-lg font-semibold text-slate-100 mb-1">Assets</h3>
          <p className="text-sm text-slate-400 mb-2">Cash & tracking accounts.</p>
          <Chart option={assetsDonutOption} height={DONUT_HEIGHT} />
        </div>
        <div className="bg-slate-800 rounded-xl p-6 border">
          <h3 className="text-lg font-semibold text-slate-100 mb-1">Liabilities</h3>
          <p className="text-sm text-slate-400 mb-2">Credit cards & loans.</p>
          <Chart option={liabilitiesDonutOption} height={DONUT_HEIGHT} />
        </div>
      </div>
    </div>
  )
}
