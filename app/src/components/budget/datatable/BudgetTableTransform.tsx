import type { BudgetSummary, Category, CategoryGroup } from '@/types'

type TableRowType = 'group' | 'category'

export interface BudgetTableRow {
  id: string
  type: TableRowType
  group?: CategoryGroup
  category?: Category
  groupId?: string
  budgetData: Record<string, BudgetRowData>
  sortOrder: number
}

export interface BudgetRowData {
  budgeted: number
  activity: number
  available: number
  year: number
  month: number
}

function hasHiddenCategories(categoryGroups: CategoryGroup[]): boolean {
  return categoryGroups.some((group) => {
    if (group.is_hidden) return true
    return group.categories?.some((category) => category.is_hidden) || false
  })
}

export function transformBudgetData(
  categoryGroups: CategoryGroup[],
  budgetSummaries: BudgetSummary[],
): BudgetTableRow[] {
  const rows: BudgetTableRow[] = []

  const sortedGroups = [...categoryGroups]
    .filter((group) => !group.is_hidden && !group.is_system_category_group)
    .sort((first, second) => first.sort_order - second.sort_order)

  for (const group of sortedGroups) {
    const groupBudgetData: Record<string, BudgetRowData> = {}

    budgetSummaries.forEach((summary) => {
      const monthKey = `${summary.year}-${summary.month}`
      const groupTotals = summary.groups?.find((entry) => entry.id === group.id)

      if (groupTotals) {
        groupBudgetData[monthKey] = {
          budgeted: groupTotals.totals.budgeted,
          activity: groupTotals.totals.activity,
          available: groupTotals.totals.available,
          year: summary.year,
          month: summary.month,
        }
      } else {
        const groupCategories = summary.categories?.filter(
          (category) => category.group_name === group.name && !category.category?.is_hidden,
        ) || []

        groupBudgetData[monthKey] = {
          budgeted: groupCategories.reduce((sum, category) => sum + (category.budget?.budgeted || 0), 0),
          activity: groupCategories.reduce((sum, category) => sum + (category.budget?.activity || 0), 0),
          available: groupCategories.reduce((sum, category) => sum + (category.budget?.available || 0), 0),
          year: summary.year,
          month: summary.month,
        }
      }
    })

    rows.push({
      id: `group-${group.id}`,
      type: 'group',
      group,
      budgetData: groupBudgetData,
      sortOrder: group.sort_order * 1000,
    })

    const allCategories = (group.categories || [])
      .filter((category) => !category.is_hidden && !category.is_system_category)

    const sortedCategories = [...allCategories].sort((first, second) => first.sort_order - second.sort_order)

    sortedCategories.forEach((category) => {
      const categoryBudgetData: Record<string, BudgetRowData> = {}

      budgetSummaries.forEach((summary) => {
        const monthKey = `${summary.year}-${summary.month}`
        const categoryBudget = summary.categories?.find((entry) => entry.category?.id === category.id)

        if (categoryBudget && categoryBudget.budget) {
          categoryBudgetData[monthKey] = {
            budgeted: categoryBudget.budget.budgeted ?? 0,
            activity: categoryBudget.budget.activity ?? 0,
            available: categoryBudget.budget.available ?? 0,
            year: summary.year,
            month: summary.month,
          }
        } else {
          categoryBudgetData[monthKey] = {
            budgeted: 0,
            activity: 0,
            available: 0,
            year: summary.year,
            month: summary.month,
          }
        }
      })

      rows.push({
        id: `category-${category.id}`,
        type: 'category',
        category,
        group,
        groupId: group.id,
        budgetData: categoryBudgetData,
        sortOrder: group.sort_order * 1000 + category.sort_order,
      })
    })
  }

  const showHiddenGroup = hasHiddenCategories(categoryGroups)
  if (showHiddenGroup) {
    const hiddenGroupBudgetData: Record<string, BudgetRowData> = {}
    budgetSummaries.forEach((summary) => {
      const monthKey = `${summary.year}-${summary.month}`
      const hiddenSummary = summary.hidden_categories_summary
      hiddenGroupBudgetData[monthKey] = {
        budgeted: hiddenSummary?.totals?.budgeted ?? 0,
        activity: hiddenSummary?.totals?.activity ?? 0,
        available: hiddenSummary?.totals?.available ?? 0,
        year: summary.year,
        month: summary.month,
      }
    })

    const hiddenCategoriesGroup: CategoryGroup = {
      id: 'hidden-categories',
      ledger_id: sortedGroups[0]?.ledger_id || '',
      name: 'Hidden Categories',
      sort_order: 9999,
      created_at: '',
      updated_at: '',
      is_hidden: false,
      is_system_category_group: false,
      categories: [],
    }

    rows.push({
      id: 'group-hidden-categories',
      type: 'group',
      group: hiddenCategoriesGroup,
      budgetData: hiddenGroupBudgetData,
      sortOrder: 9999000,
    })
  }

  return rows.sort((first, second) => first.sortOrder - second.sortOrder)
}

export function getBudgetData(row: BudgetTableRow, monthKey: string): BudgetRowData | null {
  return row.budgetData[monthKey] || null
}

export function getGroupWithCategories(rows: BudgetTableRow[], groupId: string): {
  groupIndex: number
  categoryIndices: number[]
} {
  let groupIndex = -1
  const categoryIndices: number[] = []

  rows.forEach((row, index) => {
    if (row.type === 'group' && row.group?.id === groupId) {
      groupIndex = index
    } else if (row.type === 'category' && row.groupId === groupId) {
      categoryIndices.push(index)
    }
  })

  return { groupIndex, categoryIndices }
}

export function isValidDrop(
  draggedRow: BudgetTableRow,
  targetRow: BudgetTableRow,
): boolean {
  if (draggedRow.type === 'group') {
    return targetRow.type === 'group'
  }

  if (draggedRow.type === 'category') {
    if (targetRow.type === 'category') return true
    if (targetRow.type === 'group') return true
    return false
  }

  return false
}
