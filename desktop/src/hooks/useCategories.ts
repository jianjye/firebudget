import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient } from '@/lib/api'
import { useLedgerContext } from './useLedgerContext'
import type { Category, CategoryForm, CategoryGroup, CategoryGroupForm } from '@/types'

export const categoryKeys = {
  all: (ledgerId: string) => ['categories', ledgerId] as const,
  groups: (ledgerId: string, includeHidden?: boolean) =>
    ['categoryGroups', ledgerId, { includeHidden }] as const,
}

export interface CategoryWithGroup extends Category {
  group_name: string
  group_sort_order: number
  full_name: string
}

export interface CategoryGroupWithCategories extends CategoryGroup {
  categories: Category[]
}

export function useCategories() {
  const ledgerId = useLedgerContext()

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: categoryKeys.groups(ledgerId, true),
    queryFn: () => apiClient.getCategoryGroups(ledgerId, true),
    select: (groups) =>
      groups
        .flatMap((group) => (group.categories || []).map((category) => ({
          ...category,
          _group_sort_order: group.sort_order,
        })))
        .sort((first, second) => {
          if (first._group_sort_order !== second._group_sort_order) {
            return first._group_sort_order - second._group_sort_order
          }
          return first.sort_order - second.sort_order
        })
        .map(({ _group_sort_order, ...category }) => category),
  })

  return {
    categories: data || [],
    isLoading,
    error,
    refetch,
  }
}

export function useCategoryGroups(includeHidden = false) {
  const ledgerId = useLedgerContext()

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: categoryKeys.groups(ledgerId, includeHidden),
    queryFn: () => apiClient.getCategoryGroups(ledgerId, includeHidden),
  })

  const groups: CategoryGroupWithCategories[] = (data || []).map((group) => ({
    ...group,
    categories: group.categories || [],
  }))

  return {
    groups,
    isLoading,
    error,
    refetch,
  }
}

export function useCategoriesWithGroups() {
  const ledgerId = useLedgerContext()

  const { data: groupsData, isLoading, error } = useQuery({
    queryKey: categoryKeys.groups(ledgerId, false),
    queryFn: () => apiClient.getCategoryGroups(ledgerId, false),
  })

  const categoriesWithGroups: CategoryWithGroup[] = []

  if (groupsData) {
    for (const group of groupsData) {
      const categories = group.categories || []
      for (const category of categories) {
        categoriesWithGroups.push({
          ...category,
          group_name: group.name,
          group_sort_order: group.sort_order,
          full_name: `${group.name}: ${category.name}`,
        })
      }
    }

    categoriesWithGroups.sort((first, second) => {
      if (first.group_sort_order !== second.group_sort_order) {
        return first.group_sort_order - second.group_sort_order
      }
      return first.sort_order - second.sort_order
    })
  }

  return {
    categories: categoriesWithGroups,
    isLoading,
    error,
  }
}

export function useCategoryMutations() {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  const invalidateCategoryQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['categories', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['categoryGroups', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['recurringTransactions', ledgerId, 'projected'] })
  }

  const createCategoryGroupMutation = useMutation({
    mutationFn: (data: Pick<CategoryGroupForm, 'name'>) =>
      apiClient.createCategoryGroup(ledgerId, data),
    onMutate: async (newGroupData) => {
      await queryClient.cancelQueries({ queryKey: categoryKeys.groups(ledgerId, false) })

      const previousGroups = queryClient.getQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
      )

      const nextSortOrder = previousGroups?.length
        ? Math.max(...previousGroups.map((group) => group.sort_order)) + 1
        : 1

      const optimisticGroup: CategoryGroup = {
        id: `temp-${Date.now()}`,
        ledger_id: ledgerId,
        name: newGroupData.name,
        sort_order: nextSortOrder,
        is_hidden: false,
        is_system_category_group: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        categories: [],
      }

      queryClient.setQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
        (old = []) => [...old, optimisticGroup],
      )

      return { previousGroups }
    },
    onError: (_error, _newGroup, context) => {
      if (context?.previousGroups) {
        queryClient.setQueryData(categoryKeys.groups(ledgerId, false), context.previousGroups)
      }
      toast.error('Failed to create category group. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const updateCategoryGroupMutation = useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: string
      data: Partial<Pick<CategoryGroup, 'name' | 'is_hidden'>>
    }) => apiClient.updateCategoryGroup(ledgerId, id, data),
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: categoryKeys.groups(ledgerId, false) })

      const previousGroups = queryClient.getQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
      )

      queryClient.setQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
        (old = []) => old.map((group) => (group.id === id ? { ...group, ...data } : group)),
      )

      return { previousGroups }
    },
    onError: (_error, _variables, context) => {
      if (context?.previousGroups) {
        queryClient.setQueryData(categoryKeys.groups(ledgerId, false), context.previousGroups)
      }
      toast.error('Failed to update category group. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const deleteCategoryGroupMutation = useMutation({
    mutationFn: ({
      id,
      reassignToGroupId,
    }: {
      id: string
      reassignToGroupId?: string | null
    }) =>
      apiClient.deleteCategoryGroup(ledgerId, id, reassignToGroupId),
    onMutate: async ({ id, reassignToGroupId }) => {
      await queryClient.cancelQueries({ queryKey: categoryKeys.groups(ledgerId, false) })
      await queryClient.cancelQueries({ queryKey: categoryKeys.groups(ledgerId, true) })

      const previousGroups = queryClient.getQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
      )
      const previousAllGroups = queryClient.getQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, true),
      )

      const moveAndRemove = (groups: CategoryGroup[] = []) => {
        const sourceGroup = groups.find((group) => group.id === id)
        const categoriesToMove = sourceGroup?.categories || []

        return groups
          .map((group) => {
            if (group.id === reassignToGroupId) {
              return {
                ...group,
                categories: [...(group.categories || []), ...categoriesToMove],
              }
            }
            return group
          })
          .filter((group) => group.id !== id)
      }

      queryClient.setQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
        (old = []) => moveAndRemove(old),
      )
      queryClient.setQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, true),
        (old = []) => moveAndRemove(old),
      )

      return { previousGroups, previousAllGroups }
    },
    onError: (_error, _variables, context) => {
      if (context?.previousGroups) {
        queryClient.setQueryData(categoryKeys.groups(ledgerId, false), context.previousGroups)
      }
      if (context?.previousAllGroups) {
        queryClient.setQueryData(categoryKeys.groups(ledgerId, true), context.previousAllGroups)
      }
      toast.error('Failed to delete category group. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const createCategoryMutation = useMutation({
    mutationFn: (data: CategoryForm) => apiClient.createCategory(ledgerId, data),
    onError: () => {
      toast.error('Failed to create category. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const updateCategoryMutation = useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: string
      data: Partial<Pick<Category, 'name' | 'group_id' | 'sort_order' | 'is_hidden'>>
    }) => apiClient.updateCategory(ledgerId, id, data),
    onError: () => {
      toast.error('Failed to update category. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const deleteCategoryMutation = useMutation({
    mutationFn: ({
      id,
      reassignToCategoryId,
    }: {
      id: string
      reassignToCategoryId?: string | null
    }) =>
      apiClient.deleteCategory(ledgerId, id, reassignToCategoryId),
    onError: () => {
      toast.error('Failed to delete category. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
      queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
    },
  })

  const updateVisibilityMutation = useMutation({
    mutationFn: (updates: { id: string; type: 'category' | 'group'; is_hidden: boolean }[]) =>
      apiClient.updateCategoriesVisibility(ledgerId, updates),
    onError: () => {
      toast.error('Failed to update visibility. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const batchUpdateCategorySortOrderMutation = useMutation({
    mutationFn: async ({
      groupId,
      categoryIds,
    }: {
      groupId: string
      categoryIds: string[]
    }) => {
      await apiClient.reorderCategoryGroupCategories(ledgerId, groupId, categoryIds)
    },
    onMutate: async ({ groupId, categoryIds }) => {
      await queryClient.cancelQueries({ queryKey: categoryKeys.groups(ledgerId, false) })
      await queryClient.cancelQueries({ queryKey: categoryKeys.groups(ledgerId, true) })

      const previousGroups = queryClient.getQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
      )
      const previousAllGroups = queryClient.getQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, true),
      )

      const applyReorder = (groups: CategoryGroup[] = []) =>
        groups.map((group) => {
          if (group.id !== groupId) return group

          const orderMap = new Map(categoryIds.map((id, index) => [id, index]))
          const reorderedCategories = [...(group.categories || [])].sort((first, second) => {
            const firstIndex = orderMap.get(first.id)
            const secondIndex = orderMap.get(second.id)

            if (firstIndex === undefined && secondIndex === undefined) {
              return first.sort_order - second.sort_order
            }
            if (firstIndex === undefined) return 1
            if (secondIndex === undefined) return -1
            return firstIndex - secondIndex
          })

          return {
            ...group,
            categories: reorderedCategories.map((category, index) => ({
              ...category,
              sort_order: orderMap.has(category.id) ? index + 1 : category.sort_order,
            })),
          }
        })

      queryClient.setQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, false),
        (old = []) => applyReorder(old),
      )
      queryClient.setQueryData<CategoryGroup[]>(
        categoryKeys.groups(ledgerId, true),
        (old = []) => applyReorder(old),
      )

      return { previousGroups, previousAllGroups }
    },
    onError: (_error, _variables, context) => {
      if (context?.previousGroups) {
        queryClient.setQueryData(categoryKeys.groups(ledgerId, false), context.previousGroups)
      }
      if (context?.previousAllGroups) {
        queryClient.setQueryData(categoryKeys.groups(ledgerId, true), context.previousAllGroups)
      }
      toast.error('Failed to reorder categories. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  const batchUpdateCategoryGroupSortOrderMutation = useMutation({
    mutationFn: (updates: { id: string; sort_order: number }[]) =>
      apiClient.batchUpdateCategoryGroupSortOrders(ledgerId, updates),
    onError: () => {
      toast.error('Failed to reorder groups. Please try again.')
    },
    onSettled: () => {
      invalidateCategoryQueries()
    },
  })

  return {
    createCategoryGroup: createCategoryGroupMutation.mutateAsync,
    updateCategoryGroup: (id: string, data: Partial<Pick<CategoryGroup, 'name' | 'is_hidden'>>) =>
      updateCategoryGroupMutation.mutateAsync({ id, data }),
    deleteCategoryGroup: (id: string, reassignToGroupId?: string | null) =>
      deleteCategoryGroupMutation.mutateAsync({ id, reassignToGroupId }),
    createCategory: createCategoryMutation.mutateAsync,
    updateCategory: (
      id: string,
      data: Partial<Pick<Category, 'name' | 'group_id' | 'sort_order' | 'is_hidden'>>,
    ) => updateCategoryMutation.mutateAsync({ id, data }),
    deleteCategory: (id: string, reassignToCategoryId?: string | null) =>
      deleteCategoryMutation.mutateAsync({ id, reassignToCategoryId }),
    updateCategoriesVisibility: updateVisibilityMutation.mutateAsync,
    batchUpdateCategorySortOrder: batchUpdateCategorySortOrderMutation.mutateAsync,
    batchUpdateCategoryGroupSortOrder: batchUpdateCategoryGroupSortOrderMutation.mutateAsync,
    isCreatingGroup: createCategoryGroupMutation.isPending,
    isUpdatingGroup: updateCategoryGroupMutation.isPending,
    isDeletingGroup: deleteCategoryGroupMutation.isPending,
    isCreatingCategory: createCategoryMutation.isPending,
    isUpdatingCategory: updateCategoryMutation.isPending,
    isDeletingCategory: deleteCategoryMutation.isPending,
    isUpdatingVisibility: updateVisibilityMutation.isPending,
    isReorderingCategories: batchUpdateCategorySortOrderMutation.isPending,
    isReorderingGroups: batchUpdateCategoryGroupSortOrderMutation.isPending,
  }
}

export function useHiddenCategoriesManagement() {
  const { groups, isLoading, error } = useCategoryGroups(true)

  const hiddenGroups = groups.filter((group) => group.is_hidden)
  const hiddenCategories = groups.flatMap((group) =>
    (group.categories || []).filter((category) => category.is_hidden).map((category) => ({
      ...category,
      group_name: group.name,
    })),
  )

  return {
    groups,
    hiddenGroups,
    hiddenCategories,
    isLoading,
    error,
  }
}

export function useCategoryDeletionInfo(categoryId: string | null) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: ['categoryDeletionInfo', ledgerId, categoryId],
    queryFn: () => apiClient.getCategoryDeletionInfo(ledgerId, categoryId!),
    enabled: !!ledgerId && !!categoryId,
    staleTime: 0,
  })
}

export function useCategoryGroupDeletionInfo(groupId: string | null) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: ['categoryGroupDeletionInfo', ledgerId, groupId],
    queryFn: () => apiClient.getCategoryGroupDeletionInfo(ledgerId, groupId!),
    enabled: !!ledgerId && !!groupId,
    staleTime: 0,
  })
}
