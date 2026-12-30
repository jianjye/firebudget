import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { AccountFormModal } from '../AccountFormModal'
import type { Account } from '@/types'

const LEDGER_ID = 'led-1'

const GROUP = {
  id: 'grp-1',
  ledger_id: LEDGER_ID,
  name: 'Investments',
  sort_order: 1,
  is_hidden: false,
  is_system_category_group: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const DEBT_GROUP = {
  ...GROUP,
  id: 'grp-debt',
  name: 'Debt Payments',
}

const CATEGORY = {
  id: 'cat-1',
  ledger_id: LEDGER_ID,
  group_id: GROUP.id,
  name: 'Investment Transfers',
  sort_order: 1,
  is_hidden: false,
  is_system_category: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

function mockCategories(groups = [{ ...GROUP, categories: [CATEGORY] }]) {
  mockInvoke('category_group_list', () => groups)
  mockInvoke('category_list', () => groups.flatMap((group) => group.categories ?? []))
}

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockCategories()
  mockInvoke('account_list', () => [])
  mockInvoke('account_balance_details', () => ({ balance_minor: 0 }))
})

describe('AccountFormModal — create', () => {
  it('creates a cash account with an opening balance', async () => {
    const calls: { ledgerId: string; input: Record<string, unknown> }[] = []
    mockInvoke('account_create', (args) => {
      calls.push(args as { ledgerId: string; input: Record<string, unknown> })
      const input = args.input as Record<string, unknown>
      return {
        id: 'acc-new',
        ledger_id: args.ledgerId,
        name: input.name,
        account_type: input.account_type,
        closed_at: null,
        transfer_category_id: input.transfer_category_id ?? null,
        created_at: '2026-04-17T00:00:00Z',
        updated_at: '2026-04-17T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    const onClose = vi.fn()

    renderWithQuery(<AccountFormModal open={true} onClose={onClose} />)

    await user.clear(screen.getByLabelText('Account Name'))
    await user.type(screen.getByLabelText('Account Name'), 'Checking')
    await user.type(screen.getByLabelText('Opening Balance'), '1500.50')

    await user.click(screen.getByRole('button', { name: /create/i }))

    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].ledgerId).toBe(LEDGER_ID)
    expect(calls[0].input).toMatchObject({
      name: 'Checking',
      account_type: 'cash',
      opening_balance_minor: 150050,
    })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('requires a payment category for loan accounts', async () => {
    let createCalled = false
    mockInvoke('account_create', () => {
      createCalled = true
      return {}
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Mortgage')
    await user.click(screen.getByRole('button', { name: /^Loan/i }))
    await user.click(screen.getByRole('button', { name: /create/i }))

    expect(
      await screen.findByText(/loan accounts require a payment category/i),
    ).toBeInTheDocument()
    expect(createCalled).toBe(false)
  })

  it('requires a contribution category for tracking accounts', async () => {
    let createCalled = false
    mockInvoke('account_create', () => {
      createCalled = true
      return {}
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Brokerage')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))
    await user.click(screen.getByRole('button', { name: /create/i }))

    expect(
      await screen.findByText(/tracking accounts require a contribution category/i),
    ).toBeInTheDocument()
    expect(createCalled).toBe(false)
  })

  it('disables transfer category picker while transfer groups are loading', async () => {
    let resolveGroups: ((groups: unknown[]) => void) | undefined
    mockInvoke('category_group_list', () => {
      return new Promise((resolve) => {
        resolveGroups = resolve as (groups: unknown[]) => void
      })
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Brokerage')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))

    const loadingButton = screen.getByRole('combobox', { name: /^Contribution Category is loading$/i })
    expect(loadingButton).toBeDisabled()
    expect(screen.getByText('Loading categories…')).toBeInTheDocument()
    expect(screen.queryByText('Create category...')).not.toBeInTheDocument()

    resolveGroups?.([
      {
        id: 'grp-1',
        ledger_id: LEDGER_ID,
        name: 'Investments',
        sort_order: 1,
        is_hidden: false,
        is_system_category_group: false,
        categories: [
          {
            id: 'cat-1',
            ledger_id: LEDGER_ID,
            group_id: 'grp-1',
            name: 'Investment Transfers',
            sort_order: 1,
            is_hidden: false,
            is_system_category: false,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ])

    await waitFor(() => {
      expect(
        screen.getByRole('combobox', { name: /^Contribution Category$/i }),
      ).toBeInTheDocument()
    })
  })

  it('creates a loan account by creating a category under an existing default group', async () => {
    const calls: { command: string; args: Record<string, unknown> }[] = []
    mockCategories([{ ...DEBT_GROUP, categories: [] }])
    mockInvoke('category_create', (args) => {
      calls.push({ command: 'category_create', args })
      return {
        id: 'cat-mortgage-payment',
        ledger_id: args.ledgerId,
        group_id: args.groupId,
        name: args.name,
        sort_order: 1,
        is_hidden: false,
        is_system_category: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }
    })
    mockInvoke('account_create', (args) => {
      calls.push({ command: 'account_create', args })
      const input = args.input as Record<string, unknown>
      return {
        id: 'acc-loan',
        ledger_id: args.ledgerId,
        name: input.name,
        account_type: input.account_type,
        closed_at: null,
        transfer_category_id: input.transfer_category_id,
        created_at: '2026-04-17T00:00:00Z',
        updated_at: '2026-04-17T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Mortgage')
    await user.click(screen.getByRole('button', { name: /^Loan/i }))
    await user.click(screen.getByRole('combobox', { name: 'Payment Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    expect(screen.getByLabelText('Payment Category Name')).toHaveValue('Mortgage Payment')
    expect(screen.getByLabelText('Payment Category Group')).toHaveTextContent('Debt Payments')
    await user.click(screen.getByRole('button', { name: /^Create category$/i }))
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Payment Category' })).toHaveTextContent(
        'Debt Payments / Mortgage Payment',
      )
    })
    await user.click(screen.getByRole('button', { name: /^Create$/i }))

    await waitFor(() => expect(calls.some((call) => call.command === 'account_create')).toBe(true))
    expect(calls.find((call) => call.command === 'category_create')?.args).toMatchObject({
      ledgerId: LEDGER_ID,
      groupId: DEBT_GROUP.id,
      name: 'Mortgage Payment',
    })
    expect(calls.find((call) => call.command === 'account_create')?.args.input).toMatchObject({
      name: 'Mortgage',
      account_type: 'loan',
      transfer_category_id: 'cat-mortgage-payment',
    })
  })

  it('creates the inline category with Enter without submitting the account form', async () => {
    const accountCreateCalls: Record<string, unknown>[] = []
    mockCategories([{ ...DEBT_GROUP, categories: [] }])
    mockInvoke('category_create', (args) => ({
      id: 'cat-mortgage-payment',
      ledger_id: args.ledgerId,
      group_id: args.groupId,
      name: args.name,
      sort_order: 1,
      is_hidden: false,
      is_system_category: false,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }))
    mockInvoke('account_create', (args) => {
      accountCreateCalls.push(args)
      const input = args.input as Record<string, unknown>
      return {
        id: 'acc-loan',
        ledger_id: args.ledgerId,
        name: input.name,
        account_type: input.account_type,
        closed_at: null,
        transfer_category_id: input.transfer_category_id,
        created_at: '2026-04-17T00:00:00Z',
        updated_at: '2026-04-17T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Mortgage')
    await user.click(screen.getByRole('button', { name: /^Loan/i }))
    await user.click(screen.getByRole('combobox', { name: 'Payment Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    fireEvent.keyDown(await screen.findByLabelText('Payment Category Name'), {
      key: 'Enter',
      code: 'Enter',
    })

    expect(screen.queryByText('Loan accounts require a payment category.')).not.toBeInTheDocument()
    expect(accountCreateCalls).toHaveLength(0)
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Payment Category' })).toHaveTextContent(
        'Debt Payments / Mortgage Payment',
      )
    })

    await user.click(screen.getByRole('button', { name: /^Create$/i }))

    await waitFor(() => expect(accountCreateCalls).toHaveLength(1))
    expect(accountCreateCalls[0].input).toMatchObject({
      name: 'Mortgage',
      account_type: 'loan',
      transfer_category_id: 'cat-mortgage-payment',
    })
  })

  it('keeps category creation available after a no-match search and seeds the category name', async () => {
    mockCategories([{ ...DEBT_GROUP, categories: [] }, { ...GROUP, categories: [CATEGORY] }])
    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Mortgage')
    await user.click(screen.getByRole('button', { name: /^Loan/i }))
    await user.click(screen.getByRole('combobox', { name: 'Payment Category' }))
    await user.type(await screen.findByPlaceholderText('Search categories...'), 'Escrow')

    expect(screen.getByText('No matching categories.')).toBeInTheDocument()
    expect(screen.getByText('Create category...')).toBeInTheDocument()

    await user.click(await screen.findByRole('option', { name: 'Create category...' }))

    expect(screen.getByLabelText('Payment Category Name')).toHaveValue('Escrow')
    expect(screen.getByLabelText('Payment Category Group')).toHaveTextContent('Debt Payments')
  })

  it('does not offer inline category creation when no category groups are available', async () => {
    let groupCreateCalled = false
    let categoryCreateCalled = false
    mockCategories([])
    mockInvoke('category_group_create', () => {
      groupCreateCalled = true
      return {}
    })
    mockInvoke('category_create', () => {
      categoryCreateCalled = true
      return {}
    })
    mockInvoke('account_create', () => {
      throw new Error('Account should not be created without a transfer category.')
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Brokerage')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))
    await user.click(screen.getByRole('combobox', { name: 'Contribution Category' }))

    expect(await screen.findByText('No category groups available.')).toBeInTheDocument()
    expect(screen.queryByText('Create category...')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Create$/i }))

    expect(await screen.findByText('Tracking accounts require a contribution category.')).toBeInTheDocument()
    expect(groupCreateCalled).toBe(false)
    expect(categoryCreateCalled).toBe(false)
  })

  it('retries category creation in the selected existing group', async () => {
    const categoryCreateCalls: Record<string, unknown>[] = []
    mockCategories([{ ...GROUP, categories: [] }])
    mockInvoke('category_create', (args) => {
      categoryCreateCalls.push(args)
      if (categoryCreateCalls.length === 1) {
        throw new Error('Category create failed.')
      }
      return {
        id: 'cat-brokerage-contributions',
        ledger_id: args.ledgerId,
        group_id: args.groupId,
        name: args.name,
        sort_order: 1,
        is_hidden: false,
        is_system_category: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Brokerage')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))
    await user.click(screen.getByRole('combobox', { name: 'Contribution Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    await user.click(screen.getByRole('button', { name: /^Create category$/i }))

    expect(await screen.findByText('Category create failed.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Create category$/i }))

    expect(screen.getByRole('combobox', { name: 'Contribution Category' })).toHaveTextContent(
      'Investments / Brokerage Contributions',
    )
    expect(categoryCreateCalls).toHaveLength(2)
    expect(categoryCreateCalls[0]).toMatchObject({ groupId: GROUP.id })
    expect(categoryCreateCalls[1]).toMatchObject({ groupId: GROUP.id })
  })

  it('creates a category in the manually selected existing group', async () => {
    const categoryCreateCalls: Record<string, unknown>[] = []
    const billsGroup = { ...GROUP, id: 'grp-bills', name: 'Bills', categories: [] }
    const preferredGroup = { ...DEBT_GROUP, categories: [] }
    mockCategories([billsGroup, preferredGroup])
    mockInvoke('category_create', (args) => {
      categoryCreateCalls.push(args)
      if (categoryCreateCalls.length === 1) {
        throw new Error('Category create failed.')
      }
      return {
        id: 'cat-mortgage-payment',
        ledger_id: args.ledgerId,
        group_id: args.groupId,
        name: args.name,
        sort_order: 1,
        is_hidden: false,
        is_system_category: false,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Mortgage')
    await user.click(screen.getByRole('button', { name: /^Loan/i }))
    await user.click(screen.getByRole('combobox', { name: 'Payment Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    expect(screen.getByLabelText('Payment Category Group')).toHaveTextContent('Debt Payments')
    await user.click(screen.getByLabelText('Payment Category Group'))
    await user.click(await screen.findByRole('option', { name: 'Bills' }))
    expect(screen.getByLabelText('Payment Category Group')).toHaveTextContent('Bills')
    await user.click(screen.getByRole('button', { name: /^Create category$/i }))

    expect(await screen.findByText('Category create failed.')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByLabelText('Payment Category Group')).toHaveTextContent('Bills')
    })

    await user.click(screen.getByRole('button', { name: /^Create category$/i }))

    expect(screen.getByRole('combobox', { name: 'Payment Category' })).toHaveTextContent(
      'Bills / Mortgage Payment',
    )
    expect(categoryCreateCalls).toHaveLength(2)
    expect(categoryCreateCalls[0]).toMatchObject({ groupId: billsGroup.id })
    expect(categoryCreateCalls[1]).toMatchObject({ groupId: billsGroup.id })
  })

  it('sends transfer_category_id when selecting an existing category', async () => {
    const calls: { ledgerId: string; input: Record<string, unknown> }[] = []
    mockInvoke('account_create', (args) => {
      calls.push(args as { ledgerId: string; input: Record<string, unknown> })
      const input = args.input as Record<string, unknown>
      return {
        id: 'acc-tracking',
        ledger_id: args.ledgerId,
        name: input.name,
        account_type: input.account_type,
        closed_at: null,
        transfer_category_id: input.transfer_category_id,
        created_at: '2026-04-17T00:00:00Z',
        updated_at: '2026-04-17T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Brokerage')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))
    await user.click(screen.getByRole('combobox', { name: 'Contribution Category' }))
    await user.click(await screen.findByText('Investment Transfers'))
    await user.click(screen.getByRole('button', { name: /^Create$/i }))

    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0].input).toMatchObject({
      account_type: 'tracking',
      transfer_category_id: CATEGORY.id,
    })
  })

  it('reuses an existing normalized group and category match instead of creating duplicates', async () => {
    let groupCreateCalled = false
    let categoryCreateCalled = false
    const accountCalls: { input: Record<string, unknown> }[] = []
    mockInvoke('category_group_create', () => {
      groupCreateCalled = true
      return {}
    })
    mockInvoke('category_create', () => {
      categoryCreateCalled = true
      return {}
    })
    mockInvoke('account_create', (args) => {
      accountCalls.push(args as { input: Record<string, unknown> })
      const input = args.input as Record<string, unknown>
      return {
        id: 'acc-tracking',
        ledger_id: args.ledgerId,
        name: input.name,
        account_type: input.account_type,
        closed_at: null,
        transfer_category_id: input.transfer_category_id,
        created_at: '2026-04-17T00:00:00Z',
        updated_at: '2026-04-17T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.type(screen.getByLabelText('Account Name'), 'Brokerage')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))
    await user.click(screen.getByRole('combobox', { name: 'Contribution Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    await user.clear(screen.getByLabelText('Contribution Category Name'))
    await user.type(screen.getByLabelText('Contribution Category Name'), ' investment   transfers ')
    expect(screen.getByLabelText('Contribution Category Group')).toHaveTextContent('Investments')
    await user.click(screen.getByRole('button', { name: /^Create category$/i }))
    await user.click(screen.getByRole('button', { name: /^Create$/i }))

    await waitFor(() => expect(accountCalls.length).toBe(1))
    expect(groupCreateCalled).toBe(false)
    expect(categoryCreateCalled).toBe(false)
    expect(accountCalls[0].input.transfer_category_id).toBe(CATEGORY.id)
  })

  it('uses blank-name fallback suggestions and preserves manual category edits', async () => {
    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.click(screen.getByRole('button', { name: /^Loan/i }))
    await user.click(screen.getByRole('combobox', { name: 'Payment Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    expect(screen.getByLabelText('Payment Category Name')).toHaveValue('Loan Payment')

    await user.clear(screen.getByLabelText('Payment Category Name'))
    await user.type(screen.getByLabelText('Payment Category Name'), 'Custom Debt')
    await user.click(screen.getByRole('button', { name: /^Tracking/i }))
    await user.click(screen.getByRole('combobox', { name: 'Contribution Category' }))
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))
    expect(screen.getByLabelText('Contribution Category Name')).toHaveValue('Custom Debt')

    await user.type(screen.getByLabelText('Account Name'), 'Mortgage')
    await user.click(screen.getByRole('combobox', { name: 'Contribution Category' }))
    await waitFor(() => {
      expect(screen.getByText('Create category...')).toBeInTheDocument()
    })
    await user.click(await screen.findByRole('option', { name: 'Create category...' }))

    expect(screen.getByLabelText('Contribution Category Name')).toHaveValue('Custom Debt')
  })

  it('rejects empty name', async () => {
    let createCalled = false
    mockInvoke('account_create', () => {
      createCalled = true
      return {}
    })

    const user = userEvent.setup()
    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} />)

    await user.clear(screen.getByLabelText('Account Name'))
    await user.click(screen.getByRole('button', { name: /create/i }))

    expect(await screen.findByText(/account name is required/i)).toBeInTheDocument()
    expect(createCalled).toBe(false)
  })
})

describe('AccountFormModal — edit', () => {
  const existing: Account = {
    id: 'acc-existing',
    ledger_id: LEDGER_ID,
    name: 'Old name',
    account_type: 'cash',
    closed_at: null,
    transfer_category_id: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }

  it('updates just the name field and locks the type picker', async () => {
    const calls: { id: string; input: Record<string, unknown> }[] = []
    mockInvoke('account_update', (args) => {
      calls.push(args as { id: string; input: Record<string, unknown> })
      return { ...existing, name: (args.input as { name: string }).name }
    })

    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithQuery(<AccountFormModal open={true} onClose={onClose} account={existing} />)

    // Type picker should not be clickable — it's rendered as a static row
    expect(
      screen.getByText(/account type cannot be changed after creation/i),
    ).toBeInTheDocument()

    const nameInput = screen.getByLabelText('Account Name') as HTMLInputElement
    expect(nameInput.value).toBe('Old name')

    await user.clear(nameInput)
    await user.type(nameInput, 'New name')
    await user.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toMatchObject({ id: 'acc-existing', input: { name: 'New name' } })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('shows a hidden locked transfer category in edit mode', async () => {
    const hiddenCategory = { ...CATEGORY, is_hidden: true }
    mockCategories([{ ...GROUP, categories: [hiddenCategory] }])
    const loanAccount: Account = {
      ...existing,
      account_type: 'loan',
      transfer_category_id: hiddenCategory.id,
    }

    renderWithQuery(<AccountFormModal open={true} onClose={() => {}} account={loanAccount} />)

    expect(screen.getByText('Payment Category')).toBeInTheDocument()
    expect(await screen.findByText('Investments / Investment Transfers')).toBeInTheDocument()
    expect(screen.getByText(/payment category cannot be changed after creation/i)).toBeInTheDocument()
  })
})
