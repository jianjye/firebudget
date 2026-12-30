import { useEffect, useMemo, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { useCategoryGroups, useCategoryMutations } from '@/hooks/useCategories'
import type { Category } from '@/types'
import { toast } from 'sonner'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface CategoryFormModalProps {
  open: boolean
  onClose: () => void
  category?: Category | null
  defaultGroupId?: string | null
}

export function CategoryFormModal({
  open,
  onClose,
  category,
  defaultGroupId,
}: CategoryFormModalProps) {
  const { groups } = useCategoryGroups()
  const { createCategory, updateCategory, isCreatingCategory, isUpdatingCategory } = useCategoryMutations()

  const [name, setName] = useState('')
  const [groupId, setGroupId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const isEdit = !!category
  const isSaving = isCreatingCategory || isUpdatingCategory

  const availableGroups = useMemo(
    () => groups.filter((group) => !group.is_hidden && !group.is_system_category_group),
    [groups],
  )

  useEffect(() => {
    if (!open) return
    setName(category?.name ?? '')
    setGroupId(category?.group_id ?? defaultGroupId ?? availableGroups[0]?.id ?? '')
    setError(null)
  }, [open, category, defaultGroupId, availableGroups])

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Category name is required.')
      return
    }
    if (!groupId) {
      setError('Choose a category group.')
      return
    }

    try {
      if (category) {
        await updateCategory(category.id, { name: trimmedName, group_id: groupId })
        toast.success('Category updated.')
      } else {
        await createCategory({ name: trimmedName, group_id: groupId })
        toast.success('Category created.')
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save category.')
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={isEdit ? 'Edit category' : 'New category'}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <label className="block">
          <span className="mb-2 block text-sm text-slate-300">Category name</span>
          <input
            {...TEXT_ASSIST_OFF}
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-slate-50 focus:border-purple-600 focus:outline-none"
            autoFocus
            aria-label="Category name"
          />
        </label>

        <label className="block">
          <span className="mb-2 block text-sm text-slate-300">Category group</span>
          <select
            value={groupId}
            onChange={(event) => setGroupId(event.target.value)}
            className="w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-slate-50 focus:border-purple-600 focus:outline-none"
            aria-label="Category group"
          >
            <option value="">Select a group…</option>
            {availableGroups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
        </label>

        {error && <div className="text-sm text-red-400">{error}</div>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-4 py-2 text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="rounded-md bg-purple-700 px-4 py-2 font-medium text-white hover:bg-purple-600 disabled:opacity-50"
          >
            {isSaving ? 'Saving…' : isEdit ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
