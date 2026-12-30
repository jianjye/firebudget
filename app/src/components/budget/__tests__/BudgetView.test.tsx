import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { Category, CategoryGroup, MonthSummary } from '@/types'
import { BudgetView } from '../BudgetView'

const LEDGER_ID = 'led-1'

const LEDGER = {
  id: LEDGER_ID,
  name: 'Main',
  description: null,
  currency: 'USD',
  date_format: 'MDY',
  number_format: 'comma_dot',
  setup_status: 'ready',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const BASE_GROUP: CategoryGroup = {
  id: 'grp-1',
  ledger_id: LEDGER_ID,
  name: 'Monthly',
  sort_order: 1,
  is_hidden: false,
  is_system_category_group: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const SECOND_GROUP: CategoryGroup = {
  id: 'grp-2',
  ledger_id: LEDGER_ID,
  name: 'Fixed',
  sort_order: 2,
  is_hidden: false,
  is_system_category_group: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const BASE_CATEGORIES: Category[] = [
  {
    id: 'cat-1',
    ledger_id: LEDGER_ID,
    group_id: BASE_GROUP.id,
    name: 'Groceries',
    sort_order: 1,
    is_hidden: false,
    is_system_category: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'cat-2',
    ledger_id: LEDGER_ID,
    group_id: BASE_GROUP.id,
    name: 'Rent',
    sort_order: 2,
    is_hidden: false,
    is_system_category: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
]

const SECOND_GROUP_CATEGORY: Category = {
  id: 'cat-3',
  ledger_id: LEDGER_ID,
  group_id: SECOND_GROUP.id,
  name: 'Internet',
  sort_order: 1,
  is_hidden: false,
  is_system_category: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

function makeSummary(
  year = 2026,
  month = 4,
  overrides: Partial<MonthSummary> = {},
): MonthSummary {
  return {
    year,
    month,
    income_minor: 500000,
    budgeted_minor: 150000,
    activity_minor: -80000,
    available_to_budget_minor: 350000,
    overspent_minor: 0,
    not_budgeted_last_month_minor: 50000,
    overspent_last_month_minor: 0,
    total_outflows_minor: 80000,
    total_balance_minor: 120000,
    groups: [
      {
        group_id: BASE_GROUP.id,
        group_name: BASE_GROUP.name,
        is_system: false,
        is_hidden: false,
        budgeted_minor: 150000,
        activity_minor: -80000,
        available_minor: 70000,
        categories: [
          {
            category_id: 'cat-1',
            category_name: 'Groceries',
            is_system: false,
            is_hidden: false,
            budgeted_minor: 50000,
            activity_minor: -30000,
            available_minor: 20000,
          },
          {
            category_id: 'cat-2',
            category_name: 'Rent',
            is_system: false,
            is_hidden: false,
            budgeted_minor: 100000,
            activity_minor: -50000,
            available_minor: 50000,
          },
        ],
      },
    ],
    hidden_categories_summary: {
      count: 0,
      budgeted_minor: 0,
      activity_minor: 0,
      available_minor: 0,
    },
    ...overrides,
  }
}

function mockBudgetMonthRange(handler: (args: {
  ledgerId: string
  input: { start_year: number; start_month: number; end_year: number; end_month: number }
}) => MonthSummary[]) {
  mockInvoke('budget_get_month_range', (args) => handler(args as {
    ledgerId: string
    input: { start_year: number; start_month: number; end_year: number; end_month: number }
  }))
}

function mockCategoryData(getData: () => { groups: CategoryGroup[]; categories: Category[] }) {
  mockInvoke('category_group_list', () => getData().groups)
  mockInvoke('category_list', () => getData().categories)
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({
    activeLedgerId: LEDGER_ID,
    currentMonth: 4,
    currentYear: 2026,
    preferences: {
      budgetMonthView: 1,
      sidebarCollapsed: false,
    },
  })

  mockInvoke('ledger_list', () => [LEDGER])
  mockInvoke('ledger_get', () => LEDGER)
  mockCategoryData(() => ({ groups: [BASE_GROUP], categories: BASE_CATEGORIES }))
})

describe('BudgetView', () => {
  it('renders the frontend-style budget shell and monthly totals', async () => {
    mockBudgetMonthRange(() => [makeSummary()])

    renderWithQuery(<BudgetView />)

    expect(await screen.findByRole('heading', { name: 'Budget' })).toBeInTheDocument()
    expect(screen.getByText('Plan your spending and track your progress')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '1 Month' })).toHaveAttribute('data-state', 'active')
    expect(screen.getByRole('button', { name: 'Apr 2026' })).toBeInTheDocument()
    expect(screen.getByText('Available to Budget')).toBeInTheDocument()
    expect(screen.getByText('Income for Apr:')).toBeInTheDocument()
    expect(screen.getByText('Budgeted in Apr:')).toBeInTheDocument()
    expect(screen.getByText('Monthly')).toBeInTheDocument()
    expect(screen.getByText('Groceries')).toBeInTheDocument()
    expect(screen.getByText('Rent')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /\$3,500\.00/ })).toBeInTheDocument()
  })

  it('shows the centered 3-month range across a year boundary', async () => {
    useAppStore.setState((state) => ({
      ...state,
      currentMonth: 1,
      currentYear: 2026,
      preferences: {
        ...state.preferences,
        budgetMonthView: 1,
      },
    }))

    const rangeCalls: Array<{
      ledgerId: string
      input: { start_year: number; start_month: number; end_year: number; end_month: number }
    }> = []

    mockBudgetMonthRange((args) => {
      rangeCalls.push(args)
      return [
      makeSummary(2025, 12, { available_to_budget_minor: 250000 }),
      makeSummary(2026, 1, { available_to_budget_minor: 350000 }),
      makeSummary(2026, 2, { available_to_budget_minor: 450000 }),
      ]
    })

    const user = userEvent.setup()
    renderWithQuery(<BudgetView />)

    await screen.findByRole('button', { name: 'Jan 2026' })
    await user.click(screen.getByRole('tab', { name: '3 Months' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Dec 2025 - Feb 2026' })).toBeInTheDocument()
    })
    expect(rangeCalls).toContainEqual({
      ledgerId: LEDGER_ID,
      input: {
        start_year: 2025,
        start_month: 12,
        end_year: 2026,
        end_month: 2,
      },
    })
    expect(screen.getByText('DEC 2025')).toBeInTheDocument()
    expect(screen.getByText('JAN 2026')).toBeInTheDocument()
    expect(screen.getByText('FEB 2026')).toBeInTheDocument()
  })

  it('shows six months with the selected month second from the right', async () => {
    useAppStore.setState((state) => ({
      ...state,
      currentMonth: 2,
      currentYear: 2026,
      preferences: { ...state.preferences, budgetMonthView: 6 },
    }))

    const rangeCalls: Array<{ input: { start_year: number; start_month: number; end_year: number; end_month: number } }> = []
    mockBudgetMonthRange((args) => {
      rangeCalls.push(args)
      return []
    })

    renderWithQuery(<BudgetView />)

    expect(await screen.findByRole('button', { name: 'Oct 2025 - Mar 2026' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '6 Months' })).toHaveAttribute('data-state', 'active')
    await waitFor(() => {
      expect(rangeCalls.map((call) => call.input)).toContainEqual({
        start_year: 2025,
        start_month: 10,
        end_year: 2026,
        end_month: 3,
      })
    })
    expect(await screen.findByText('OCT 2025')).toBeInTheDocument()
    expect(screen.getByText('MAR 2026')).toBeInTheDocument()
  })

  it('steps one month with the arrows and a full screen with the page buttons and Shift', async () => {
    useAppStore.setState((state) => ({
      ...state,
      currentMonth: 2,
      currentYear: 2026,
      preferences: { ...state.preferences, budgetMonthView: 3 },
    }))
    mockBudgetMonthRange(() => [])

    const user = userEvent.setup()
    renderWithQuery(<BudgetView />)

    await screen.findByRole('button', { name: 'Jan - Mar 2026' })

    await user.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(screen.getByRole('button', { name: 'Dec 2025 - Feb 2026' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Back 3 months' }))
    expect(screen.getByRole('button', { name: 'Sep - Nov 2025' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Forward 3 months' }))
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.getByRole('button', { name: 'Jan - Mar 2026' })).toBeInTheDocument()

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('button', { name: 'Dec 2025 - Feb 2026' })).toBeInTheDocument()

    await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
    expect(screen.getByRole('button', { name: 'Mar - May 2026' })).toBeInTheDocument()
  })

  it('shows an error instead of placeholder zeros when the months fail to load', async () => {
    mockBudgetMonthRange(() => {
      throw new Error('Maximum 6 months per request.')
    })

    renderWithQuery(<BudgetView />)

    expect(await screen.findByText(/Could not load the budget for these months/)).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument()
  })

  it('shows zero-value monthly headers in 3-month view when the range has no data', async () => {
    mockBudgetMonthRange(() => [])

    const user = userEvent.setup()
    renderWithQuery(<BudgetView />)

    await screen.findByRole('button', { name: 'Apr 2026' })
    await user.click(screen.getByRole('tab', { name: '3 Months' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Mar - May 2026' })).toBeInTheDocument()
    })

    expect(screen.getAllByText('Available to Budget')).toHaveLength(3)
    expect(screen.getAllByText('$0.00').length).toBeGreaterThanOrEqual(3)
  })

  it('edits a budget cell and sends the desktop budget update command in minor units', async () => {
    let currentMonth = makeSummary()
    mockBudgetMonthRange(() => [currentMonth])

    const updateCalls: Array<{
      ledgerId: string
      categoryId: string
      year: number
      month: number
      budgetedMinor: number
    }> = []

    mockInvoke('budget_update_amount', (args) => {
      const input = args as {
        ledgerId: string
        categoryId: string
        year: number
        month: number
        budgetedMinor: number
      }

      updateCalls.push(input)
      currentMonth = {
        ...currentMonth,
        groups: currentMonth.groups.map((group) => ({
          ...group,
          categories: group.categories.map((category) =>
            category.category_id === input.categoryId
              ? { ...category, budgeted_minor: input.budgetedMinor }
              : category,
          ),
        })),
      }

      return {
        id: 'bud-1',
        ledger_id: input.ledgerId,
        category_id: input.categoryId,
        year: input.year,
        month: input.month,
        budgeted_minor: input.budgetedMinor,
        activity_minor: -30000,
        available_minor: input.budgetedMinor - 30000,
        created_at: '2026-04-01T00:00:00Z',
        updated_at: '2026-04-01T00:00:00Z',
      }
    })

    const user = userEvent.setup()
    renderWithQuery(<BudgetView />)

    const groceriesRow = await screen.findByRole('row', { name: /Groceries/ })

    await user.click(within(groceriesRow).getByRole('button', { name: '500.00' }))
    const input = await screen.findByRole('textbox')
    await user.clear(input)
    await user.type(input, '1234.56')
    await user.tab()

    await waitFor(() => {
      expect(updateCalls).toEqual([
        {
          ledgerId: LEDGER_ID,
          categoryId: 'cat-1',
          year: 2026,
          month: 4,
          budgetedMinor: 123456,
        },
      ])
    })
  })

  it('opens hidden category management from the hidden categories row', async () => {
    const hiddenCategory: Category = {
      ...BASE_CATEGORIES[0],
      id: 'cat-hidden',
      name: 'Secret stash',
      is_hidden: true,
      sort_order: 3,
    }

    mockCategoryData(() => ({
      groups: [BASE_GROUP],
      categories: [...BASE_CATEGORIES, hiddenCategory],
    }))

    mockBudgetMonthRange(() => [
      makeSummary(2026, 4, {
        hidden_categories_summary: {
          count: 1,
          budgeted_minor: 10000,
          activity_minor: -2000,
          available_minor: 8000,
        },
      }),
    ])

    const user = userEvent.setup()
    renderWithQuery(<BudgetView />)

    const hiddenRow = await screen.findByRole('row', { name: /Hidden Categories/ })

    await user.click(within(hiddenRow).getByRole('button', { name: 'Manage' }))

    expect(await screen.findByRole('dialog', { name: 'Hidden Categories' })).toBeInTheDocument()
    expect(screen.getByText('Secret stash')).toBeInTheDocument()
  })

  it('reorders categories through drag and drop', async () => {
    let categories = [...BASE_CATEGORIES]
    const reorderCalls: Array<{ groupId: string; categoryIds: string[] }> = []

    mockCategoryData(() => ({ groups: [BASE_GROUP], categories }))
    mockBudgetMonthRange(() => [makeSummary()])
    mockInvoke('category_group_reorder_categories', (args) => {
      const input = args as { groupId: string; categoryIds: string[] }
      reorderCalls.push(input)

      const byId = new Map(categories.map((category) => [category.id, category]))
      categories = input.categoryIds.map((categoryId, index) => ({
        ...byId.get(categoryId)!,
        sort_order: index + 1,
      }))

      return null
    })

    renderWithQuery(<BudgetView />)

    const groceriesRow = await screen.findByRole('row', { name: /Groceries/ })
    const rentRow = await screen.findByRole('row', { name: /Rent/ })
    const dragHandle = groceriesRow?.querySelector('[data-drag-handle]')

    expect(groceriesRow).not.toBeNull()
    expect(rentRow).not.toBeNull()
    expect(dragHandle).not.toBeNull()

    fireEvent.mouseDown(dragHandle!)
    fireEvent.mouseEnter(rentRow!)
    fireEvent.mouseUp(rentRow!)

    await waitFor(() =>
      expect(reorderCalls).toEqual([
        {
          groupId: BASE_GROUP.id,
          categoryIds: ['cat-2', 'cat-1'],
        },
      ]),
    )
  })

  it('moves a category to the top of another group as position one', async () => {
    let categories = [...BASE_CATEGORIES, SECOND_GROUP_CATEGORY]
    const updateCalls: Array<{ id: string; group_id?: string; sort_order?: number }> = []
    const reorderCalls: Array<{ groupId: string; categoryIds: string[] }> = []

    mockCategoryData(() => ({ groups: [BASE_GROUP, SECOND_GROUP], categories }))
    mockBudgetMonthRange(() => [makeSummary()])

    mockInvoke('category_update', (args) => {
      const input = args as {
        id: string
        input: { group_id?: string; sort_order?: number }
      }

      updateCalls.push({ id: input.id, ...input.input })
      categories = categories.map((category) =>
        category.id === input.id
          ? {
              ...category,
              group_id: input.input.group_id ?? category.group_id,
              sort_order: input.input.sort_order ?? category.sort_order,
            }
          : category,
      )

      return categories.find((category) => category.id === input.id)!
    })

    mockInvoke('category_group_reorder_categories', (args) => {
      const input = args as { groupId: string; categoryIds: string[] }
      reorderCalls.push(input)

      const byId = new Map(categories.map((category) => [category.id, category]))
      categories = categories.map((category) =>
        category.group_id !== input.groupId
          ? category
          : {
              ...byId.get(category.id)!,
              sort_order: input.categoryIds.indexOf(category.id) + 1 || category.sort_order,
            },
      )

      return null
    })

    renderWithQuery(<BudgetView />)

    const rentRow = await screen.findByRole('row', { name: /Rent/ })
    const internetRow = await screen.findByRole('row', { name: /Internet/ })
    const dragHandle = rentRow?.querySelector('[data-drag-handle]')

    expect(dragHandle).not.toBeNull()

    fireEvent.mouseDown(dragHandle!)
    fireEvent.mouseMove(internetRow!, { clientY: -1 })
    fireEvent.mouseEnter(internetRow!, { clientY: -1 })
    fireEvent.mouseUp(internetRow!)

    await waitFor(() =>
      expect(updateCalls).toEqual([
        {
          id: 'cat-2',
          group_id: SECOND_GROUP.id,
          sort_order: 0,
        },
      ]),
    )

    await waitFor(() =>
      expect(reorderCalls).toEqual([
        {
          groupId: BASE_GROUP.id,
          categoryIds: ['cat-1'],
        },
        {
          groupId: SECOND_GROUP.id,
          categoryIds: ['cat-2', 'cat-3'],
        },
      ]),
    )
  })

  it('dropping a category onto a group row inserts at the top of that group', async () => {
    let categories = [...BASE_CATEGORIES, SECOND_GROUP_CATEGORY]
    const reorderCalls: Array<{ groupId: string; categoryIds: string[] }> = []

    mockCategoryData(() => ({ groups: [BASE_GROUP, SECOND_GROUP], categories }))
    mockBudgetMonthRange(() => [makeSummary()])

    mockInvoke('category_update', (args) => {
      const input = args as {
        id: string
        input: { group_id?: string; sort_order?: number }
      }

      categories = categories.map((category) =>
        category.id === input.id
          ? {
              ...category,
              group_id: input.input.group_id ?? category.group_id,
              sort_order: input.input.sort_order ?? category.sort_order,
            }
          : category,
      )

      return categories.find((category) => category.id === input.id)!
    })

    mockInvoke('category_group_reorder_categories', (args) => {
      const input = args as { groupId: string; categoryIds: string[] }
      reorderCalls.push(input)

      const byId = new Map(categories.map((category) => [category.id, category]))
      categories = categories.map((category) =>
        category.group_id !== input.groupId
          ? category
          : {
              ...byId.get(category.id)!,
              sort_order: input.categoryIds.indexOf(category.id) + 1 || category.sort_order,
            },
      )

      return null
    })

    renderWithQuery(<BudgetView />)

    const rentRow = await screen.findByRole('row', { name: /Rent/ })
    const fixedGroupRow = await screen.findByRole('row', { name: /Fixed/ })
    const dragHandle = rentRow?.querySelector('[data-drag-handle]')

    expect(dragHandle).not.toBeNull()

    fireEvent.mouseDown(dragHandle!)
    fireEvent.mouseMove(fixedGroupRow!, { clientY: 999 })
    fireEvent.mouseEnter(fixedGroupRow!, { clientY: 999 })
    fireEvent.mouseUp(fixedGroupRow!)

    await waitFor(() =>
      expect(reorderCalls).toEqual([
        {
          groupId: BASE_GROUP.id,
          categoryIds: ['cat-1'],
        },
        {
          groupId: SECOND_GROUP.id,
          categoryIds: ['cat-2', 'cat-3'],
        },
      ]),
    )
  })

  it('shows a bottom insertion line when hovering a group row with a dragged category', async () => {
    let categories = [...BASE_CATEGORIES, SECOND_GROUP_CATEGORY]

    mockCategoryData(() => ({ groups: [BASE_GROUP, SECOND_GROUP], categories }))
    mockBudgetMonthRange(() => [makeSummary()])

    mockInvoke('category_update', (args) => {
      const input = args as {
        id: string
        input: { group_id?: string; sort_order?: number }
      }

      categories = categories.map((category) =>
        category.id === input.id
          ? {
              ...category,
              group_id: input.input.group_id ?? category.group_id,
              sort_order: input.input.sort_order ?? category.sort_order,
            }
          : category,
      )

      return categories.find((category) => category.id === input.id)!
    })

    mockInvoke('category_group_reorder_categories', () => null)

    renderWithQuery(<BudgetView />)

    const rentRow = await screen.findByRole('row', { name: /Rent/ })
    const fixedGroupRow = await screen.findByRole('row', { name: /Fixed/ })
    const dragHandle = rentRow?.querySelector('[data-drag-handle]')

    expect(dragHandle).not.toBeNull()

    fireEvent.mouseDown(dragHandle!)
    fireEvent.mouseMove(fixedGroupRow!, { clientY: 999 })
    fireEvent.mouseEnter(fixedGroupRow!, { clientY: 999 })

    const groupCells = within(fixedGroupRow!).getAllByRole('cell')

    expect(groupCells[0]?.className).toContain('border-b-2')
    expect(groupCells[0]?.className).toContain('border-b-purple-400')
    expect(groupCells[0]?.className).not.toContain('border-t-2')
    expect(groupCells[0]?.className).not.toContain('border-t-4')
  })

  it('disables 3-month and 6-month views and falls back to 1 month when the container is too narrow', async () => {
    useAppStore.getState().updatePreference('budgetMonthView', 3)
    mockCategoryData(() => ({ groups: [BASE_GROUP], categories: BASE_CATEGORIES }))
    mockBudgetMonthRange(() => [makeSummary()])

    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700)
    try {
      renderWithQuery(<BudgetView />)

      expect(await screen.findByRole('button', { name: 'Apr 2026' })).toBeInTheDocument()
      expect(screen.getByRole('tab', { name: '1 Month' })).toHaveAttribute('data-state', 'active')
      expect(screen.getByRole('tab', { name: '3 Months' })).toBeDisabled()
      expect(screen.getByRole('tab', { name: '6 Months' })).toBeDisabled()
    } finally {
      widthSpy.mockRestore()
    }
  })
})
