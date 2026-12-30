import { useMemo, useState } from 'react'
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useCategoryDeletionInfo, useCategoryGroups, useCategoryMutations } from '@/hooks/useCategories'
import type { Category } from '@/types'

interface DeleteCategoryModalProps {
  category: Category | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DeleteCategoryModal({ category, open, onOpenChange }: DeleteCategoryModalProps) {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('')
  const [isDeleting, setIsDeleting] = useState(false)
  const { groups } = useCategoryGroups(false)
  const { data: deletionInfo, isLoading: isLoadingInfo } = useCategoryDeletionInfo(
    open ? category?.id ?? null : null,
  )
  const { deleteCategory } = useCategoryMutations()

  const availableCategories = useMemo(() => {
    const result: Array<{ groupName: string; categories: Category[] }> = []

    for (const group of groups) {
      if (group.is_system_category_group) continue

      const validCategories = (group.categories || []).filter(
        (candidate) => !candidate.is_system_category && candidate.id !== category?.id,
      )

      if (validCategories.length > 0) {
        result.push({
          groupName: group.name,
          categories: validCategories,
        })
      }
    }

    return result
  }, [groups, category?.id])
  const hasTargetCategories = availableCategories.length > 0

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) setSelectedCategoryId('')
    onOpenChange(newOpen)
  }

  const handleDelete = async () => {
    if (!category || (hasDataToMove && !selectedCategoryId)) return

    setIsDeleting(true)
    try {
      await deleteCategory(category.id, hasDataToMove ? selectedCategoryId : null)
      toast.success('Category deleted', {
        description: hasDataToMove
          ? `"${category.name}" has been deleted, with its data moved to the selected category.`
          : `"${category.name}" has been deleted.`,
      })
      handleOpenChange(false)
    } catch (error) {
      toast.error('Failed to delete category', {
        description: error instanceof Error ? error.message : 'Please try again.',
      })
    } finally {
      setIsDeleting(false)
    }
  }

  if (!category) return null

  const canDelete = deletionInfo?.can_delete ?? false
  const transactionCount = deletionInfo?.transaction_count ?? 0
  const budgetAssignmentCount = deletionInfo?.budget_assignment_count ?? 0
  const recurringRuleCount = deletionInfo?.recurring_rule_count ?? 0
  const hasDataToMove = deletionInfo?.has_data_to_move ?? true
  const dialogDescription = !isLoadingInfo && !canDelete
    ? 'This category cannot be deleted.'
    : hasDataToMove
      ? 'Choose a category to move transactions, budget assignments, and recurring schedules to before deletion.'
      : 'This category has no transactions, budget assignments, or recurring schedules, so it can be deleted directly.'

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center sm:text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-950 ring-8 ring-red-950">
            <AlertTriangle className="h-7 w-7 text-red-400" />
          </div>
          <DialogTitle className="text-xl">Delete "{category.name}"?</DialogTitle>
          <DialogDescription className="pt-3 text-center">
            {dialogDescription}
          </DialogDescription>
        </DialogHeader>

        {isLoadingInfo ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
          </div>
        ) : !canDelete ? (
          <div className="rounded-lg border border-red-900 bg-red-950 p-4 text-center">
            <p className="text-sm text-red-400">
              This category cannot be deleted. It may be a system category or used as a transfer category for an account.
            </p>
          </div>
        ) : hasDataToMove ? (
          <>
            <div className="space-y-2 rounded-lg border bg-slate-900 p-4">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">Transactions to move:</span>
                <span className="font-medium">{transactionCount.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">Budget months to merge:</span>
                <span className="font-medium">{budgetAssignmentCount.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">Recurring schedules to move:</span>
                <span className="font-medium">{recurringRuleCount.toLocaleString()}</span>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="target-category" className="text-sm">
                Move transactions, budgets, and recurring schedules to:
              </Label>
              {hasTargetCategories ? (
                <Select value={selectedCategoryId} onValueChange={setSelectedCategoryId} disabled={isDeleting}>
                  <SelectTrigger id="target-category" className="w-full">
                    <SelectValue placeholder="Select a category..." />
                  </SelectTrigger>
                  <SelectContent className="max-h-64 bg-slate-900 border-slate-600 data-[side=bottom]:translate-y-2">
                    {availableCategories.map((group) => (
                      <div key={group.groupName} className="px-0.5">
                        <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">
                          {group.groupName}
                        </div>
                        {group.categories.map((candidate) => (
                          <SelectItem
                            key={candidate.id}
                            value={candidate.id}
                            className="px-2 py-1 pr-8 text-sm text-slate-300 hover:bg-slate-700 focus:bg-slate-700 [&>span:first-child]:left-auto [&>span:first-child]:right-2"
                          >
                            {candidate.name}
                          </SelectItem>
                        ))}
                      </div>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="rounded-md border bg-slate-900 px-3 py-2 text-sm text-slate-400">
                  Create or unhide another category before deleting this one.
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="rounded-lg border bg-slate-900 p-4 text-center">
            <p className="text-sm text-slate-400">
              Nothing will be moved to another category.
            </p>
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2 pt-2">
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            className="flex-1 sm:flex-none"
            disabled={isDeleting}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleDelete}
            disabled={!canDelete || (hasDataToMove && !selectedCategoryId) || isDeleting}
            className="min-w-[100px] flex-1 sm:flex-none"
          >
            {isDeleting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Deleting...
              </>
            ) : (
              <>
                <Trash2 className="h-4 w-4" />
                Delete
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
