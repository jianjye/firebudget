import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Category } from '@/types'
import { CategoryCellEditable } from '../CategoryCellEditable'

type CategoryOption = Category & { group_name?: string; group_sort_order?: number }

function category(
  id: string,
  name: string,
  groupName: string,
  groupSortOrder: number,
  sortOrder: number,
  systemKey: string | null = null,
): CategoryOption {
  return {
    id,
    ledger_id: 'led-1',
    group_id: `group-${groupName}`,
    name,
    sort_order: sortOrder,
    is_hidden: false,
    is_system_category: systemKey !== null,
    system_key: systemKey,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    group_name: groupName,
    group_sort_order: groupSortOrder,
  }
}

// Mirrors a fresh ledger: the system "Account Activity" group has sort order 0 and user groups follow.
const categories: CategoryOption[] = [
  category('inflow', 'Available to Budget', 'Account Activity', 0, 1, 'inflow'),
  category('transfer', 'Transfer', 'Account Activity', 0, 2, 'transfer'),
  category('asset-adjustment', 'Asset Adjustment', 'Account Activity', 0, 3, 'asset_adjustment'),
  category('interest-fees', 'Loan Interest & Fees', 'Account Activity', 0, 4, 'loan_interest_fees'),
  category('rent', 'Rent', 'Monthly Bills', 1, 1),
  category('utilities', 'Utilities', 'Monthly Bills', 1, 2),
  category('groceries', 'Groceries', 'Everyday', 2, 1),
]

describe('CategoryCellEditable', () => {
  it('pins Available to Budget under an Inflow heading, then user groups, then other system categories', async () => {
    const user = userEvent.setup()
    render(<CategoryCellEditable value="" onChange={vi.fn()} categories={categories} />)

    await user.click(screen.getByRole('combobox'))
    const listbox = await screen.findByRole('listbox')

    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Available to Budget',
      'Rent',
      'Utilities',
      'Groceries',
      'Asset Adjustment',
      'Loan Interest & Fees',
    ])
    expect(within(listbox).getByText('Inflow')).toBeInTheDocument()
    expect(within(listbox).getByText('Monthly Bills')).toBeInTheDocument()
    expect(within(listbox).getByText('Everyday')).toBeInTheDocument()
    expect(within(listbox).getAllByText('Account Activity')).toHaveLength(1)
  })

  it('shows the selected built-in category by its name', () => {
    render(<CategoryCellEditable value="inflow" onChange={vi.fn()} categories={categories} />)

    expect(screen.getByRole('combobox')).toHaveTextContent('Available to Budget')
  })

  it('only pins the built-in category, not a user category with the same name', async () => {
    const user = userEvent.setup()
    const withUserCategory = [...categories, category('user-atb', 'Available to Budget', 'Everyday', 2, 2)]
    render(<CategoryCellEditable value="" onChange={vi.fn()} categories={withUserCategory} />)

    await user.click(screen.getByRole('combobox'))
    const options = within(await screen.findByRole('listbox')).getAllByRole('option').map((option) => option.textContent)

    expect(options.slice(0, 5)).toEqual(['Available to Budget', 'Rent', 'Utilities', 'Groceries', 'Available to Budget'])
  })

  it('finds built-in categories by key, so a renamed one still sorts correctly', async () => {
    const user = userEvent.setup()
    const renamed = categories.map((item) => (item.id === 'inflow' ? { ...item, name: 'Income In' } : item))
    render(<CategoryCellEditable value="" onChange={vi.fn()} categories={renamed} />)

    await user.click(screen.getByRole('combobox'))
    const options = within(await screen.findByRole('listbox')).getAllByRole('option').map((option) => option.textContent)

    expect(options[0]).toBe('Income In')
    expect(options).not.toContain('Transfer')
  })

  it('wraps ArrowDown from the last option to the first, and ArrowUp from the first to the last', async () => {
    const user = userEvent.setup()
    render(<CategoryCellEditable value="interest-fees" onChange={vi.fn()} categories={categories} />)

    await user.click(screen.getByRole('combobox'))
    const listbox = await screen.findByRole('listbox')
    const option = (name: string) => within(listbox).getByRole('option', { name })
    await waitFor(() => expect(option('Loan Interest & Fees')).toHaveFocus())

    await user.keyboard('{ArrowDown}')
    expect(option('Available to Budget')).toHaveFocus()

    await user.keyboard('{ArrowUp}')
    expect(option('Loan Interest & Fees')).toHaveFocus()
  })
})
