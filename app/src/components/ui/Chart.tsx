/**
 * Thin ECharts wrapper that enforces our theme + renderer + sizing.
 */

import ReactECharts from 'echarts-for-react'
import type { EChartsOption } from 'echarts'
import { echarts } from '@/lib/echarts-setup'
import { CHART_HEIGHT } from '@/lib/echarts-helpers'

interface ChartProps {
  option: EChartsOption
  height?: number
  className?: string
  notMerge?: boolean
  onEvents?: Record<string, (params: any) => void>
}

export function Chart({ option, height = CHART_HEIGHT, className, notMerge, onEvents }: ChartProps) {
  return (
    <ReactECharts
      echarts={echarts}
      option={option}
      notMerge={notMerge}
      theme="firebudget"
      style={{ height, width: '100%' }}
      opts={{ renderer: 'canvas' }}
      lazyUpdate={true}
      className={className}
      onEvents={onEvents}
    />
  )
}
