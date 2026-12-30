export const FIREBUDGET_THEME = {
  backgroundColor: 'transparent',
  color: [
    '#4992ff', '#7cffb2', '#fddd60', '#ff6e76',
    '#58d9f9', '#05c091', '#ff8a45', '#8d48e3', '#dd79ff',
  ],
  categoryAxis: {
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: {
      show: true,
      lineStyle: { color: 'rgba(255,255,255,0.06)', type: 'dashed' as const },
    },
    axisLabel: { color: 'rgba(255,255,255,0.4)', fontSize: 12 },
  },
  valueAxis: {
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: {
      show: true,
      lineStyle: { color: 'rgba(255,255,255,0.06)', type: 'dashed' as const },
    },
    axisLabel: { color: 'rgba(255,255,255,0.4)', fontSize: 12 },
  },
  tooltip: {
    backgroundColor: 'rgba(23, 23, 23, 0.85)',
    borderColor: 'rgba(115, 115, 115, 0.5)',
    borderWidth: 1,
    textStyle: { color: '#f5f5f5', fontSize: 13 },
    extraCssText:
      'backdrop-filter: blur(24px); border-radius: 12px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); padding: 12px 16px;',
  },
}
