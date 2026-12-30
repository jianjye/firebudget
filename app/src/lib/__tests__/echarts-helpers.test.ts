import { describe, expect, it } from 'vitest'
import { escapeHtml, safeCssColor, tooltipRow, tooltipTitle, tw } from '../echarts-helpers'

const IMG_PAYLOAD = '<img src=x onerror="document.title=\'xss\'">'
const SCRIPT_PAYLOAD = '"><script>alert(1)</script>'

// Renders helper output the way ECharts does (innerHTML) and returns the root.
function render(html: string) {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })

  it('escapes an existing entity so it displays literally', () => {
    expect(escapeHtml('&amp;')).toBe('&amp;amp;')
    expect(render(escapeHtml('Food &amp; Drink')).textContent).toBe('Food &amp; Drink')
  })

  it('stringifies non-string values', () => {
    expect(escapeHtml(42)).toBe('42')
    expect(escapeHtml(undefined)).toBe('')
  })
})

describe('safeCssColor', () => {
  it('accepts hex and rgb()/rgba() colours, including the palette', () => {
    expect(safeCssColor(tw.emerald[400])).toBe('#34d399')
    expect(safeCssColor('#fff')).toBe('#fff')
    expect(safeCssColor('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)')
    expect(safeCssColor('rgba(192, 132, 252, 0.04)')).toBe('rgba(192, 132, 252, 0.04)')
  })

  it('rejects anything that could leave the style attribute', () => {
    expect(safeCssColor('red;background:url(x)')).toBeUndefined()
    expect(safeCssColor('#fff" onmouseover="alert(1)')).toBeUndefined()
    expect(safeCssColor('#fff;"><img src=x>')).toBeUndefined()
    expect(safeCssColor('expression(alert(1))')).toBeUndefined()
    expect(safeCssColor({ type: 'linear' })).toBeUndefined()
    expect(safeCssColor(undefined)).toBeUndefined()
  })
})

describe('tooltipTitle', () => {
  it.each([IMG_PAYLOAD, SCRIPT_PAYLOAD])('renders %s as text', (payload) => {
    const html = tooltipTitle(payload)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script')
    const root = render(html)
    expect(root.querySelector('img, script')).toBeNull()
    expect(root.textContent).toBe(payload)
  })
})

describe('tooltipRow', () => {
  it('escapes the label and the value', () => {
    const html = tooltipRow(IMG_PAYLOAD, SCRIPT_PAYLOAD)
    expect(html).toContain('&lt;img src=x onerror=&quot;document.title=&#39;xss&#39;&quot;&gt;')
    expect(html).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;')
    const root = render(html)
    expect(root.querySelector('img, script')).toBeNull()
    expect(root.textContent).toContain(IMG_PAYLOAD)
    expect(root.textContent).toContain(SCRIPT_PAYLOAD)
  })

  it('keeps & and < in a name literal', () => {
    const root = render(tooltipRow('Food & Drink <2026>', '$1,234.00'))
    expect(root.textContent).toContain('Food & Drink <2026>')
    expect(root.textContent).toContain('$1,234.00')
  })

  it('draws the dot and value colour for palette colours', () => {
    const root = render(tooltipRow('Income', '$1', tw.emerald[400], tw.red[400]))
    const spans = root.querySelectorAll('span')
    expect(spans).toHaveLength(3)
    expect((spans[1] as HTMLElement).style.background).toContain('rgb(52, 211, 153)')
    expect((spans[2] as HTMLElement).style.color).toBe('rgb(248, 113, 113)')
  })

  it('drops a hostile dot colour and value colour', () => {
    const hostile = '#fff;" onmouseover="alert(1)'
    const html = tooltipRow('Label', '$1', hostile, hostile)
    expect(html).not.toContain('onmouseover')
    const root = render(html)
    expect(root.querySelectorAll('span')).toHaveLength(2)
    expect(root.querySelector('[onmouseover]')).toBeNull()
  })

  it('handles very long strings', () => {
    const long = '<b>'.repeat(10_000)
    const root = render(tooltipRow(long, long))
    expect(root.querySelector('b')).toBeNull()
    expect(root.textContent).toContain(long)
  })
})
