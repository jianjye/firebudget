import type { FormEventHandler } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CurrencyCombobox } from '../LedgerFormFields'

describe('CurrencyCombobox', () => {
  it('does not submit a parent form when opening the currency picker', async () => {
    const submitSpy = vi.fn()
    const user = userEvent.setup()
    const handleSubmit: FormEventHandler<HTMLFormElement> = (event) => {
      event.preventDefault()
      submitSpy()
    }

    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Element.prototype.scrollIntoView = vi.fn()

    render(
      <form onSubmit={handleSubmit}>
        <CurrencyCombobox
          value="USD"
          onChange={() => {}}
          currencies={[
            { code: 'USD', name: 'US Dollar', symbol: '$', minor_unit: 2 },
            { code: 'EUR', name: 'Euro', symbol: 'EUR', minor_unit: 2 },
          ]}
        />
      </form>,
    )

    await user.click(screen.getByRole('combobox'))

    expect(submitSpy).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('Search currency...')).toBeInTheDocument()
  })
})
