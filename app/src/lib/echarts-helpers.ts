/**
 * Shared helpers for ECharts report components:
 * gradient builders, tooltip HTML helpers, option fragments.
 */

import { graphic } from 'echarts/core'
import type { EChartsOption } from 'echarts'

export const MONO_FONT_FAMILY = 'JetBrains Mono Variable, JetBrains Mono, monospace'

// ============================================================
// TAILWIND COLOR PALETTE
// ============================================================
// Single source of truth for all chart colors.
// Values are Tailwind CSS v4 color hex values.

export const tw = {
  neutral: {
    50: '#fafafa', 100: '#f5f5f5', 200: '#e5e5e5', 300: '#d4d4d4',
    400: '#a3a3a3', 500: '#737373', 600: '#525252', 700: '#404040',
    800: '#262626', 900: '#171717', 950: '#0a0a0a',
  },
  rose: {
    50: '#fff1f2', 100: '#ffe4e6', 200: '#fecdd3', 300: '#fda4af',
    400: '#fb7185', 500: '#f43f5e', 600: '#e11d48', 700: '#be123c',
    800: '#9f1239', 900: '#881337', 950: '#4c0519',
  },
  red: {
    50: '#fef2f2', 100: '#fee2e2', 200: '#fecaca', 300: '#fca5a5',
    400: '#f87171', 500: '#ef4444', 600: '#dc2626', 700: '#b91c1c',
    800: '#991b1b', 900: '#7f1d1d', 950: '#450a0a',
  },
  amber: {
    50: '#fffbeb', 100: '#fef3c7', 200: '#fde68a', 300: '#fcd34d',
    400: '#fbbf24', 500: '#f59e0b', 600: '#d97706', 700: '#b45309',
    800: '#92400e', 900: '#78350f', 950: '#451a03',
  },
  yellow: {
    300: '#fde047',
  },
  emerald: {
    50: '#ecfdf5', 100: '#d1fae5', 200: '#a7f3d0', 300: '#6ee7b7',
    400: '#34d399', 500: '#10b981', 600: '#059669', 700: '#047857',
    800: '#065f46', 900: '#064e3b', 950: '#022c22',
  },
  lime: {
    300: '#bef264', 400: '#a3e635', 500: '#84cc16', 600: '#65a30d',
    700: '#4d7c0f', 800: '#3f6212', 900: '#365314',
  },
  cyan: {
    50: '#ecfeff', 100: '#cffafe', 200: '#a5f3fc', 300: '#67e8f9',
    400: '#22d3ee', 500: '#06b6d4', 600: '#0891b2', 700: '#0e7490',
    800: '#155e75', 900: '#164e63', 950: '#083344',
  },
  sky: {
    300: '#7dd3fc', 400: '#38bdf8', 500: '#0ea5e9', 600: '#0284c7',
    700: '#0369a1', 800: '#075985', 900: '#0c4a6e',
  },
  blue: {
    50: '#eff6ff', 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd',
    400: '#60a5fa', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8',
    800: '#1e40af', 900: '#1e3a8a', 950: '#172554',
  },
  purple: {
    50: '#faf5ff', 100: '#f3e8ff', 200: '#e9d5ff', 300: '#d8b4fe',
    400: '#c084fc', 500: '#a855f7', 600: '#9333ea', 700: '#7e22ce',
    800: '#6b21a8', 900: '#581c87', 950: '#3b0764',
  },
  pink: {
    50: '#fdf2f8', 100: '#fce7f3', 200: '#fbcfe8', 300: '#f9a8d4',
    400: '#f472b6', 500: '#ec4899', 600: '#db2777', 700: '#be185d',
    800: '#9d174d', 900: '#831843', 950: '#500724',
  },
  indigo: {
    400: '#818cf8',
  },
  slate: {
    500: '#64748b',
  },
} as const

// ============================================================
// CONSTANTS
// ============================================================

export const CHART_HEIGHT = 320

/**
 * Semantic colors for report-specific data series.
 * @deprecated Migrate to `tw.*` references. Will be removed once all charts are updated.
 */
export const SEMANTIC_COLORS = {
  income: tw.emerald[400],
  expense: tw.red[400],
  budget: tw.indigo[400],
  netFlow: tw.purple[400],
  savingsRate: tw.amber[400],
} as const

/**
 * Account type semantic colors.
 * @deprecated Migrate to `tw.*` references. Will be removed once all charts are updated.
 */
export const ACCOUNT_TYPE_COLORS = {
  cash: tw.emerald[500],
  credit: tw.red[500],
  loan: tw.amber[500],
  tracking: tw.blue[500],
} as const

// ============================================================
// GRADIENT BUILDERS
// ============================================================

/** Bottom-to-top LinearGradient for vertical bars. */
export function barGradient(color: string) {
  return new graphic.LinearGradient(0, 1, 0, 0, [
    { offset: 0, color: adjustAlpha(color, 0.7) },
    { offset: 1, color },
  ])
}

/** Left-to-right LinearGradient for horizontal bars. */
export function hBarGradient(color: string) {
  return new graphic.LinearGradient(0, 0, 1, 0, [
    { offset: 0, color: adjustAlpha(color, 0.7) },
    { offset: 1, color },
  ])
}

/** Top-to-bottom area fill gradient. */
export function areaGradient(color: string, topOpacity = 0.4, bottomOpacity = 0.02) {
  return new graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: adjustAlpha(color, topOpacity) },
    { offset: 1, color: adjustAlpha(color, bottomOpacity) },
  ])
}

/** Hex color → rgba with given alpha. */
function adjustAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

// ============================================================
// AXIS POINTER STYLES
// ============================================================

/** Dashed purple cursor line for line/area charts. */
export function lineAxisPointer(): EChartsOption['tooltip'] {
  return {
    axisPointer: {
      type: 'line',
      lineStyle: {
        color: tw.purple[400],
        width: 1,
        opacity: 0.2,
        type: [4, 4] as number[],
      },
    },
  }
}

/** Subtle purple shadow cursor for bar charts. */
export function barAxisPointer(): EChartsOption['tooltip'] {
  return {
    axisPointer: {
      type: 'shadow',
      shadowStyle: {
        color: 'rgba(192, 132, 252, 0.04)',
      },
    },
  }
}

// ============================================================
// GRID PRESETS
// ============================================================

/** Standard grid with containLabel. */
export function standardGrid() {
  return {
    left: 12,
    right: 12,
    top: 12,
    bottom: 40,
    containLabel: true,
  }
}

/** Grid with left margin for horizontal bar labels. */
export function horizontalGrid() {
  return {
    left: 100,
    right: 24,
    top: 12,
    bottom: 40,
    containLabel: false,
  }
}

// ============================================================
// PIE CENTER LABEL
// ============================================================

/** ECharts `graphic` elements for donut center text. */
export function pieCenterLabel(value: string, subtitle?: string) {
  const elements: any[] = [
    {
      type: 'text',
      left: 'center',
      top: subtitle ? '42%' : '47%',
      style: {
        text: value,
        fill: tw.neutral[100],
        fontSize: 20,
        fontWeight: 700,
        fontFamily: MONO_FONT_FAMILY,
        textAlign: 'center',
      },
    },
  ]
  if (subtitle) {
    elements.push({
      type: 'text',
      left: 'center',
      top: '55%',
      style: {
        text: subtitle,
        fill: tw.neutral[500],
        fontSize: 12,
        textAlign: 'center',
      },
    })
  }
  return elements
}

// ============================================================
// TOOLTIP HTML HELPERS
// ============================================================

// ECharts writes a tooltip formatter's return value to `innerHTML`, and
// labels come from user data (category, group, account and payee names,
// including imported ones). Every helper below escapes its text arguments and
// accepts only plain colour values, so callers pass raw strings and never HTML.

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escapes text for use in HTML content or a quoted attribute value. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char])
}

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RGB_COLOR = /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/i

/** Returns `color` if it is a plain hex or rgb()/rgba() colour, otherwise undefined. */
export function safeCssColor(color: unknown): string | undefined {
  if (typeof color !== 'string') return undefined
  const trimmed = color.trim()
  return HEX_COLOR.test(trimmed) || RGB_COLOR.test(trimmed) ? trimmed : undefined
}

/**
 * Returns HTML string for a tooltip row. `label` and `value` are plain text.
 * `dotColor` draws a leading dot and `valueColor` colours the value; a colour
 * that is not a plain hex or rgb()/rgba() value is ignored.
 */
export function tooltipRow(label: string, value: string, dotColor?: string, valueColor?: string) {
  const safeDot = safeCssColor(dotColor)
  const dot = safeDot
    ? `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${safeDot};margin-right:6px;vertical-align:middle"></span>`
    : ''
  const valueStyle = safeCssColor(valueColor) ?? tw.neutral[100]
  return `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;font-size:13px;line-height:1.8">
    <span style="color:${tw.neutral[400]}">${dot}${escapeHtml(label)}</span>
    <span style="color:${valueStyle};font-weight:500">${escapeHtml(value)}</span>
  </div>`
}

/** Tooltip header (bold title line). `title` is plain text. */
export function tooltipTitle(title: string) {
  return `<div style="font-weight:600;color:${tw.neutral[100]};margin-bottom:4px;font-size:13px">${escapeHtml(title)}</div>`
}

/** Tooltip divider line. */
export function tooltipDivider() {
  return '<div style="border-top:1px solid rgba(115,115,115,0.3);margin:4px 0"></div>'
}

// ============================================================
// ANIMATION
// ============================================================

export const ANIMATION_DURATION = 800
export const ANIMATION_EASING = 'cubicOut'

// ============================================================
// GAUGE COLOR STOPS
// ============================================================

/** Color stops for gauge arc: green → yellow → red. */
export const GAUGE_COLOR_STOPS: [number, string][] = [
  [0.7, tw.emerald[400]],
  [0.9, tw.amber[400]],
  [1, tw.red[400]],
]
