import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { useCategoryMutations } from '@/hooks/useCategories'
import type { CategoryGroup } from '@/types'
import { toast } from 'sonner'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface CategoryGroupFormModalProps {
  open: boolean
  onClose: () => void
  group?: CategoryGroup | null
}

export function CategoryGroupFormModal({
  open,
  onClose,
  group,
}: CategoryGroupFormModalProps) {
  const { createCategoryGroup, updateCategoryGroup, isCreatingGroup, isUpdatingGroup } = useCategoryMutations()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const isEdit = !!group
  const isSaving = isCreatingGroup || isUpdatingGroup

  useEffect(() => {
    if (!open) return
    setName(group?.name ?? '')
    setError(null)
  }, [open, group])

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Group name is required.')
      return
    }

    try {
      if (group) {
        await updateCategoryGroup(group.id, { name: trimmedName })
        toast.success('Category group updated.')
      } else {
        await createCategoryGroup({ name: trimmedName })
        toast.success('Category group created.')
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save category group.')
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={isEdit ? 'Edit category group' : 'New category group'}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <label className="block">
          <span className="mb-2 block text-sm text-slate-300">Group name</span>
          <input
            {...TEXT_ASSIST_OFF}
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-slate-50 focus:border-purple-600 focus:outline-none"
            autoFocus
            aria-label="Category group name"
          />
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
