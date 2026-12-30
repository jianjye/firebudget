import { isInflowCategory, isSystemCategory } from '@/lib/systemCategories'
import type { Category } from '@/types'

type PickerCategory = Category & { group_name?: string; group_sort_order?: number }

export interface CategoryPickerGroup<T extends PickerCategory> {
  key: string
  groupName: string
  categories: T[]
}

// Shared ordering for category pickers. Inflow ("Available to Budget") is picked often, so it's
// pinned first under an "Inflow" heading; the other system categories (Asset Adjustment, Loan
// Interest & Fees) are mostly set automatically, so they sit below the user's own groups.
// Transfer is never offered.
export function groupCategoriesForPicker<T extends PickerCategory>(categories: T[]): CategoryPickerGroup<T>[] {
  const pinned: T[] = []
  const systemRest: T[] = []
  const groupsMap: { [key: string]: { categories: T[]; groupSortOrder: number } } = {}

  categories.forEach((category) => {
    if (category.is_system_category) {
      if (isSystemCategory(category, 'transfer')) return
      if (isInflowCategory(category)) pinned.push(category)
      else systemRest.push(category)
      return
    }

    const groupName = category.group_name || 'Other'
    const groupSortOrder = category.group_sort_order ?? 999
    if (!groupsMap[groupName]) {
      groupsMap[groupName] = { categories: [], groupSortOrder }
    }
    groupsMap[groupName].categories.push(category)
  })

  const userGroups = Object.entries(groupsMap)
    .sort(([, first], [, second]) => first.groupSortOrder - second.groupSortOrder)
    .map(([groupName, { categories: grouped }]) => ({
      key: `group:${groupName}`,
      groupName,
      categories: grouped,
    }))

  return [
    ...(pinned.length > 0 ? [{ key: 'inflow', groupName: 'Inflow', categories: pinned }] : []),
    ...userGroups,
    ...(systemRest.length > 0
      ? [{ key: 'system', groupName: systemRest[0].group_name || 'Account Activity', categories: systemRest }]
      : []),
  ]
}
