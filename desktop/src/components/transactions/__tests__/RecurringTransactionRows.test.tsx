import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { Account, RecurringRule, UpdateRecurringRuleInput } from '@/types'
import { RecurringTransactionRows } from '../RecurringTransactionRows'

const LEDGER_ID = 'ledger-1'

const checking: Account = {
  id: 'account-checking',
  ledger_id: LEDGER_ID,
  name: 'Checking',
  account_type: 'cash',
  closed_at: null,
  transfer_category_id: null,
  current_balance_minor: 100_000,
  opening_balance_minor: 100_000,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const savings: Account = {
  ...checking,
  id: 'account-savings',
  name: 'Savings',
}

const regularRule: RecurringRule = {
  id: 'rule-rent',
  ledger_id: LEDGER_ID,
  rule_kind: 'regular',
  source_account_id: checking.id,
  destination_account_id: null,
  category_id: 'category-rent',
  payee: 'City Apartments',
  memo: 'Rent autopay',
  amount_minor: -184_000,
  start_date: '2026-07-01',
  next_date: '2026-07-01',
  interval_count: 1,
  interval_unit: 'month',
  anchor_day: 1,
  anchor_is_month_end: false,
  end_date: null,
  stopped_at: null,
  revision: 1,
  source_account_name: checking.name,
  destination_account_name: null,
  category_display: 'Rent',
  source_account_is_closed: false,
  destination_account_is_closed: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const transferRule: RecurringRule = {
  ...regularRule,
  id: 'rule-transfer',
  rule_kind: 'transfer',
  destination_account_id: savings.id,
  category_id: null,
  payee: '',
  memo: 'Monthly buffer',
  amount_minor: 50_000,
  next_date: '2026-06-20',
  source_account_name: checking.name,
  destination_account_name: savings.name,
  category_display: null,
  destination_account_is_closed: false,
}

const categoryGroup = {
  id: 'group-1',
  ledger_id: LEDGER_ID,
  name: 'Monthly Bills',
  sort_order: 1,
  is_hidden: false,
  is_system_category_group: false,
  categories: [{
    id: 'category-rent',
    ledger_id: LEDGER_ID,
    group_id: 'group-1',
    name: 'Rent',
    sort_order: 1,
    is_hidden: false,
    is_system_category: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

type RecurringRowsProps = ComponentProps<typeof RecurringTransactionRows>

function recurringProps(
  rules: RecurringRule[],
  overrides: Partial<RecurringRowsProps> = {},
): RecurringRowsProps {
  return {
    rules,
    isLoading: false,
    error: null,
    isAccountView: false,
    dateFormat: 'MDY' as const,
    numberFormat: 'comma_dot' as const,
    minorUnit: 2,
    onRetry: vi.fn(),
    onRetrySweep: vi.fn(async () => undefined),
    onUpdate: vi.fn(async () => undefined),
    onStop: vi.fn(async () => undefined),
    onEnter: vi.fn(async () => undefined),
    ...overrides,
  }
}

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID, transactionViews: {} })
  for (const scope of ['all', checking.id, savings.id]) {
    useAppStore.getState().updateTransactionView(`${LEDGER_ID}:${scope}`, { recurringExpanded: true })
  }
  mockInvoke('ledger_get', () => ({
    id: LEDGER_ID,
    name: 'Household',
    currency: 'USD',
    currency_minor_unit: 2,
    date_format: 'MDY',
    number_format: 'comma_dot',
    setup_status: 'ready',
  }))
  mockInvoke('account_list', () => [checking, savings])
  mockInvoke('category_group_list', () => [categoryGroup])
  mockInvoke('category_list', () => categoryGroup.categories)
  mockInvoke('transaction_payee_suggestions', () => [])
  mockInvoke('recurring_transaction_preview', (args) => {
    const input = args.input as { start_date: string }
    return { dates: [input.start_date, '2026-08-01', '2026-09-01'] }
  })
})

describe('RecurringTransactionRows', () => {
  it('remembers expansion and collapse independently when switching accounts and remounting', async () => {
    useAppStore.setState({ transactionViews: {} })
    const user = userEvent.setup()
    const props = recurringProps([regularRule], { isAccountView: true, currentAccountId: checking.id })
    const view = renderWithQuery(<RecurringTransactionRows {...props} />)
    expect(screen.getByRole('button', { name: 'Recurring 1' })).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: 'Recurring 1' }))
    view.rerender(<RecurringTransactionRows {...props} currentAccountId={savings.id} />)
    expect(screen.getByRole('button', { name: 'Recurring 1' })).toHaveAttribute('aria-expanded', 'false')
    view.rerender(<RecurringTransactionRows {...props} />)
    expect(screen.getByText('City Apartments')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Recurring 1' }))
    view.unmount()
    renderWithQuery(<RecurringTransactionRows {...props} />)
    expect(screen.getByRole('button', { name: 'Recurring 1' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('renders as a collapsible group above transaction rows', async () => {
    const user = userEvent.setup()
    useAppStore.setState({ transactionViews: {} })
    renderWithQuery(<RecurringTransactionRows {...recurringProps([regularRule, transferRule])} />)

    expect(screen.getByRole('button', { name: 'Recurring 2' })).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: 'Recurring 2' }))

    expect(screen.getByText('City Apartments')).toBeInTheDocument()
    expect(screen.getByText('Transfer to Savings')).toBeInTheDocument()
    expect(screen.getAllByText('Every 1 month')).toHaveLength(2)

    await user.click(screen.getByRole('button', { name: 'Recurring 2' }))

    expect(screen.queryByText('City Apartments')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Recurring 2' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows an end date on the rule and marks a rule past it as ended', async () => {
    const onEnter = vi.fn(async () => undefined)
    renderWithQuery(
      <RecurringTransactionRows
        {...recurringProps([
          { ...regularRule, end_date: '2027-01-01' },
          { ...transferRule, next_date: '2026-07-20', end_date: '2026-06-20' },
        ], { onEnter })}
      />,
    )

    expect(screen.getByText('Every 1 month · until 01/01/2027')).toBeInTheDocument()
    expect(screen.getByText('Every 1 month · ended 06/20/2026')).toBeInTheDocument()
    expect(screen.getByText('Ended')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Recurring actions for Transfer to Savings' }))
    expect(await screen.findByRole('menuitem', { name: 'Enter transaction' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('saves a changed end date with the schedule', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn<(
      id: string,
      input: UpdateRecurringRuleInput,
    ) => Promise<void>>(async () => undefined)
    renderWithQuery(
      <RecurringTransactionRows {...recurringProps([{ ...regularRule, end_date: '2027-01-01' }], { onUpdate })} />,
    )

    await user.click(screen.getByText('City Apartments'))
    await user.click(screen.getByRole('textbox', { name: 'Date' }))
    const endInput = await screen.findByRole('textbox', { name: 'End date' })
    expect(endInput).toHaveValue('01/01/2027')
    await user.click(screen.getByRole('button', { name: 'Clear end date' }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1))
    expect(onUpdate.mock.calls[0]?.[1]).toMatchObject({ end_date: null })
  })

  it('submits the revision captured when editing began', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn<(
      id: string,
      input: UpdateRecurringRuleInput,
    ) => Promise<void>>(async () => undefined)
    const props = recurringProps([regularRule], { onUpdate })
    const { rerender } = renderWithQuery(<RecurringTransactionRows {...props} />)

    await user.click(screen.getByText('City Apartments'))

    rerender(
      <RecurringTransactionRows
        {...recurringProps([{ ...regularRule, revision: 2 }], { onUpdate })}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1))
    expect(onUpdate.mock.calls[0]?.[1]).toMatchObject({ expected_revision: 1 })
  })

  it('keeps a transfer as an inflow when editing from its destination account', async () => {
    const user = userEvent.setup()
    renderWithQuery(
      <RecurringTransactionRows
        {...recurringProps([transferRule], {
          isAccountView: true,
          currentAccountId: savings.id,
        })}
      />,
    )

    await user.click(screen.getByText('Transfer from Checking'))

    expect(screen.getByDisplayValue('Transfer: Checking')).toBeInTheDocument()
    expect(screen.getByDisplayValue('500')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Convert transfer to regular transaction' })).not.toBeInTheDocument()
  })

  it('supports entering early and stopping with confirmation', async () => {
    const user = userEvent.setup()
    const onEnter = vi.fn(async () => undefined)
    const onStop = vi.fn(async () => undefined)
    renderWithQuery(
      <RecurringTransactionRows
        {...recurringProps([regularRule], { onEnter, onStop })}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Recurring actions for City Apartments' }))
    await user.click(await screen.findByText('Enter transaction'))
    await waitFor(() => expect(onEnter).toHaveBeenCalledWith(regularRule.id))

    await user.click(screen.getByRole('button', { name: 'Recurring actions for City Apartments' }))
    await user.click(await screen.findByText('Stop recurring'))
    expect(await screen.findByText('Stop recurring transaction?')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Stop Recurring' }))
    await waitFor(() => expect(onStop).toHaveBeenCalledWith(regularRule.id, regularRule.revision))
  })

  it('preserves edited values and shows the backend reason after a save failure', async () => {
    const user = userEvent.setup()
    const onUpdate = vi.fn(async () => {
      throw new Error('This schedule was updated elsewhere. Refresh and try again.')
    })
    renderWithQuery(
      <RecurringTransactionRows
        {...recurringProps([regularRule], { onUpdate })}
      />,
    )

    await user.click(screen.getByText('City Apartments'))
    const payee = screen.getByDisplayValue('City Apartments')
    await user.clear(payee)
    await user.type(payee, 'Updated Apartments')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This schedule was updated elsewhere. Refresh and try again.',
    )
    expect(screen.getByDisplayValue('Updated Apartments')).toBeInTheDocument()
  })

  it('shows rejected enter and retry actions inline without escaping their handlers', async () => {
    const user = userEvent.setup()
    const onEnter = vi.fn(async () => {
      throw new Error('Entry could not be generated.')
    })
    const onRetrySweep = vi.fn(async () => {
      throw new Error('Catch-up could not be retried.')
    })
    renderWithQuery(
      <RecurringTransactionRows
        {...recurringProps([regularRule], {
          onEnter,
          onRetrySweep,
          sweepStatus: { result: null, error: 'Catch-up needs attention.' },
        })}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Recurring actions for City Apartments' }))
    await user.click(await screen.findByText('Enter transaction'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Entry could not be generated.')

    await user.click(screen.getByRole('button', { name: 'Retry catch-up' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Catch-up could not be retried.')
  })

  it('closes and refreshes a stale stop confirmation after rejection', async () => {
    const user = userEvent.setup()
    const onStop = vi.fn(async () => {
      throw new Error('Recurring transaction changed since it was opened.')
    })
    const onRetry = vi.fn(async () => undefined)
    renderWithQuery(
      <RecurringTransactionRows
        {...recurringProps([regularRule], { onStop, onRetry })}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Recurring actions for City Apartments' }))
    await user.click(await screen.findByText('Stop recurring'))
    await user.click(screen.getByRole('button', { name: 'Stop Recurring' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Recurring transaction changed since it was opened.',
    )
    expect(screen.queryByText('Stop recurring transaction?')).not.toBeInTheDocument()
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
