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
import { useCategoryGroupDeletionInfo, useCategoryGroups, useCategoryMutations } from '@/hooks/useCategories'
import type { CategoryGroup } from '@/types'

interface DeleteCategoryGroupModalProps {
  group: CategoryGroup | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DeleteCategoryGroupModal({ group, open, onOpenChange }: DeleteCategoryGroupModalProps) {
  const [selectedGroupId, setSelectedGroupId] = useState<string>('')
  const [isDeleting, setIsDeleting] = useState(false)
  const { groups } = useCategoryGroups(false)
  const { data: deletionInfo, isLoading: isLoadingInfo } = useCategoryGroupDeletionInfo(
    open ? group?.id ?? null : null,
  )
  const { deleteCategoryGroup } = useCategoryMutations()

  const availableGroups = useMemo(
    () => groups.filter((candidate) => !candidate.is_system_category_group && candidate.id !== group?.id),
    [groups, group?.id],
  )
  const hasTargetGroups = availableGroups.length > 0

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) setSelectedGroupId('')
    onOpenChange(newOpen)
  }

  const handleDelete = async () => {
    if (!group || (hasCategoriesToMove && !selectedGroupId)) return

    setIsDeleting(true)
    try {
      await deleteCategoryGroup(group.id, hasCategoriesToMove ? selectedGroupId : null)
      toast.success('Category group deleted', {
        description: hasCategoriesToMove
          ? `"${group.name}" has been deleted and its categories moved.`
          : `"${group.name}" has been deleted.`,
      })
      handleOpenChange(false)
    } catch (error) {
      toast.error('Failed to delete category group', {
        description: error instanceof Error ? error.message : 'Please try again.',
      })
    } finally {
      setIsDeleting(false)
    }
  }

  if (!group) return null

  const canDelete = deletionInfo?.can_delete ?? false
  const categoryCount = deletionInfo?.category_count ?? 0
  const hiddenCategoryCount = deletionInfo?.hidden_category_count ?? 0
  const visibleCategoryCount = deletionInfo?.visible_category_count ?? Math.max(categoryCount - hiddenCategoryCount, 0)
  const totalTransactionCount = deletionInfo?.total_transaction_count ?? 0
  const hasCategoriesToMove = categoryCount > 0
  const hasOnlyHiddenCategories = hasCategoriesToMove && visibleCategoryCount === 0 && hiddenCategoryCount > 0
  const categoryCountDisplay = hiddenCategoryCount > 0
    ? hasOnlyHiddenCategories
      ? `${hiddenCategoryCount.toLocaleString()} hidden`
      : `${categoryCount.toLocaleString()} (${hiddenCategoryCount.toLocaleString()} hidden)`
    : categoryCount.toLocaleString()
  const dialogDescription = isLoadingInfo
    ? 'Checking group contents before deletion.'
    : !canDelete
      ? 'This group cannot be deleted.'
      : hasOnlyHiddenCategories
        ? 'This group only contains hidden categories. Choose a group to move them to before deletion.'
      : hasCategoriesToMove
        ? 'Choose a group to move the categories to before deletion.'
        : 'This group has no categories, so it can be deleted directly.'

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center sm:text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-950 ring-8 ring-red-950">
            <AlertTriangle className="h-7 w-7 text-red-400" />
          </div>
          <DialogTitle className="text-xl">Delete "{group.name}"?</DialogTitle>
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
              This group cannot be deleted. It may be a system category group.
            </p>
          </div>
        ) : hasCategoriesToMove ? (
          <>
            <div className="space-y-2 rounded-lg border bg-slate-900 p-4">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">Categories to move:</span>
                <span className="font-medium">{categoryCountDisplay}</span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">Total transactions in group:</span>
                <span className="font-medium">{totalTransactionCount.toLocaleString()}</span>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="target-group" className="text-sm">
                Move categories to:
              </Label>
              {hasTargetGroups ? (
                <Select value={selectedGroupId} onValueChange={setSelectedGroupId} disabled={isDeleting}>
                  <SelectTrigger id="target-group" className="w-full">
                    <SelectValue placeholder="Select a group..." />
                  </SelectTrigger>
                  <SelectContent>
                    {availableGroups.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidate.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="rounded-md border bg-slate-900 px-3 py-2 text-sm text-slate-400">
                  Create or unhide another category group before deleting this one.
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="rounded-lg border bg-slate-900 p-4 text-center">
            <p className="text-sm text-slate-400">
              Nothing will be moved to another group.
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
            disabled={!canDelete || (hasCategoriesToMove && !selectedGroupId) || isDeleting}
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
