import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { RecurrenceFields, type RecurrenceEditorValue } from '../RecurrenceFields'

const LEDGER_ID = 'ledger-1'
const previewCalls: Array<Record<string, unknown>> = []

function Harness({
  initial,
  onValue,
}: {
  initial: RecurrenceEditorValue
  onValue: (value: RecurrenceEditorValue) => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <RecurrenceFields
      date="2026-11-05"
      value={value}
      onChange={(next) => {
        setValue(next)
        onValue(next)
      }}
    />
  )
}

function renderFields(end_date: string | null = null) {
  const onValue = vi.fn<(value: RecurrenceEditorValue) => void>()
  renderWithQuery(
    <Harness
      initial={{ enabled: true, interval_count: 1, interval_unit: 'month', end_date }}
      onValue={onValue}
    />,
  )
  return { onValue, endInput: screen.getByRole('textbox', { name: 'End date' }) }
}

beforeEach(() => {
  previewCalls.length = 0
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('ledger_get', () => ({
    id: LEDGER_ID,
    name: 'Household',
    currency: 'USD',
    currency_minor_unit: 2,
    date_format: 'MDY',
    number_format: 'comma_dot',
    setup_status: 'ready',
  }))
  mockInvoke('recurring_transaction_preview', (args) => {
    const input = args.input as { start_date: string; end_date?: string | null }
    previewCalls.push(input)
    const dates = [input.start_date, '2026-12-05', '2027-01-05']
    return { dates: input.end_date ? dates.filter((date) => date <= input.end_date!) : dates }
  })
})

describe('RecurrenceFields end date', () => {
  it('starts empty as "Never" and keeps the rule open-ended', async () => {
    const { endInput } = renderFields()
    expect(endInput).toHaveValue('')
    expect(endInput).toHaveAttribute('placeholder', 'Never')
    expect(await screen.findByText('Next: 12/05/2026 · 01/05/2027')).toBeInTheDocument()
    expect(screen.getByText('Repeats every 1 month.')).toBeInTheDocument()
  })

  it('stores a typed date as YYYY-MM-DD and limits the preview to it', async () => {
    const user = userEvent.setup()
    const { endInput, onValue } = renderFields()

    await user.type(endInput, '12/05/2026')

    expect(onValue).toHaveBeenLastCalledWith(expect.objectContaining({ end_date: '2026-12-05' }))
    expect(await screen.findByText('Next: 12/05/2026')).toBeInTheDocument()
    expect(screen.getByText('Repeats every 1 month, last on or before 12/05/2026.')).toBeInTheDocument()
    await waitFor(() => expect(previewCalls[previewCalls.length - 1]).toMatchObject({ end_date: '2026-12-05' }))
  })

  it('says when no dates remain after this one', async () => {
    renderFields('2026-11-05')
    expect(screen.getByRole('textbox', { name: 'End date' })).toHaveValue('11/05/2026')
    expect(await screen.findByText('No more dates after this one.')).toBeInTheDocument()
  })

  it('flags text that is not a date and an end before the first date', async () => {
    const user = userEvent.setup()
    const { endInput, onValue } = renderFields()

    await user.type(endInput, '13/40')
    expect(screen.getByText('Enter the end date as MM/DD/YYYY.')).toBeInTheDocument()
    expect(endInput).toHaveAttribute('aria-invalid', 'true')
    // The typed text is kept so saving reports it instead of silently dropping it.
    expect(onValue).toHaveBeenLastCalledWith(expect.objectContaining({ end_date: '13/40' }))

    // A two-digit year or an impossible day is not taken as a date.
    await user.clear(endInput)
    await user.type(endInput, '5/1/27')
    expect(screen.getByText('Enter the end date as MM/DD/YYYY.')).toBeInTheDocument()
    await user.clear(endInput)
    await user.type(endInput, '02/31/2027')
    expect(screen.getByText('Enter the end date as MM/DD/YYYY.')).toBeInTheDocument()

    await user.clear(endInput)
    await user.type(endInput, '11/04/2026')
    expect(screen.getByText('The end date is before this date.')).toBeInTheDocument()
    expect(previewCalls.some((call) => call.end_date === '2026-11-04')).toBe(false)
  })

  it('clears back to no end date', async () => {
    const user = userEvent.setup()
    const { endInput, onValue } = renderFields('2027-01-05')
    expect(endInput).toHaveValue('01/05/2027')

    await user.click(screen.getByRole('button', { name: 'Clear end date' }))

    expect(endInput).toHaveValue('')
    expect(onValue).toHaveBeenLastCalledWith(expect.objectContaining({ end_date: null }))
  })
})
