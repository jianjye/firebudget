import { useState } from 'react'
import { Eye, EyeOff, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useCategoryMutations } from '@/hooks/useCategories'
import { DeleteCategoryModal } from './DeleteCategoryModal'
import { DeleteCategoryGroupModal } from './DeleteCategoryGroupModal'
import type { Category, CategoryGroup } from '@/types'

interface CategoryNameEditorProps {
  type: 'category' | 'group'
  item: {
    id: string
    name: string
    is_hidden: boolean
    is_system_category?: boolean
    is_system_category_group?: boolean
  }
  children: React.ReactNode
}

export function CategoryNameEditor({ type, item, children }: CategoryNameEditorProps) {
  const [open, setOpen] = useState(false)
  const [newName, setNewName] = useState(item?.name || '')
  const [isUpdating, setIsUpdating] = useState(false)
  const [isTogglingVisibility, setIsTogglingVisibility] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const { updateCategory, updateCategoryGroup, updateCategoriesVisibility } = useCategoryMutations()

  const canDelete = type === 'category'
    ? !item?.is_system_category
    : !item?.is_system_category_group

  const handleSave = async () => {
    if (newName.trim() && newName !== item?.name && item?.id && !isUpdating) {
      setIsUpdating(true)
      try {
        if (type === 'category') {
          await updateCategory(item.id, { name: newName.trim() })
        } else {
          await updateCategoryGroup(item.id, { name: newName.trim() })
        }
        setOpen(false)
      } catch (error) {
        console.error(`Failed to update ${type}:`, error)
      } finally {
        setIsUpdating(false)
      }
    } else {
      setOpen(false)
    }
  }

  const handleCancel = () => {
    setNewName(item?.name || '')
    setOpen(false)
  }

  const handleOpen = (isOpen: boolean) => {
    setOpen(isOpen)
    if (isOpen) setNewName(item?.name || '')
  }

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      handleSave()
    } else if (event.key === 'Escape') {
      handleCancel()
    }
  }

  const handleClick = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    handleOpen(true)
  }

  const handleMouseDown = (event: React.MouseEvent) => {
    event.stopPropagation()
  }

  const handleToggleVisibility = async () => {
    if (item?.id && !isTogglingVisibility) {
      setIsTogglingVisibility(true)
      try {
        await updateCategoriesVisibility([
          {
            id: item.id,
            type: type === 'category' ? 'category' : 'group',
            is_hidden: !item.is_hidden,
          },
        ])
      } catch (error) {
        console.error(`Failed to toggle ${type} visibility:`, error)
      } finally {
        setIsTogglingVisibility(false)
      }
    }
  }

  if (!item) return <>{children}</>

  const categoryForModal: Category | null = type === 'category' ? {
    id: item.id,
    ledger_id: '',
    group_id: '',
    name: item.name,
    sort_order: 0,
    is_system_category: item.is_system_category ?? false,
    is_hidden: item.is_hidden,
    created_at: '',
    updated_at: '',
  } : null

  const groupForModal: CategoryGroup | null = type === 'group' ? {
    id: item.id,
    ledger_id: '',
    name: item.name,
    sort_order: 0,
    is_system_category_group: item.is_system_category_group ?? false,
    is_hidden: item.is_hidden,
    created_at: '',
    updated_at: '',
  } : null

  return (
    <>
      <Popover open={open} onOpenChange={handleOpen}>
        <PopoverTrigger asChild>
          <span
            onClick={handleClick}
            onMouseDown={handleMouseDown}
            className="hover:bg-slate-900 rounded px-1 py-0.5 transition-colors cursor-pointer inline-block"
            style={{ pointerEvents: 'auto' }}
          >
            {children}
          </span>
        </PopoverTrigger>
        <PopoverContent side="right" align="start">
          <div className="space-y-3">
            <Input
              id="name"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={`Enter ${type} name`}
              autoFocus
              autoComplete="off"
              data-1p-ignore="true"
              disabled={isUpdating}
            />

            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                onClick={handleToggleVisibility}
                disabled={isTogglingVisibility}
                className="h-8 w-8 text-slate-400 hover:text-slate-100"
                title={item.is_hidden ? 'Show category' : 'Hide category'}
              >
                {isTogglingVisibility ? (
                  <div className="w-4 h-4 border-2 border-slate-600 border-t-slate-400 rounded-full animate-spin" />
                ) : item.is_hidden ? (
                  <Eye className="w-4 h-4" />
                ) : (
                  <EyeOff className="w-4 h-4" />
                )}
              </Button>
              {canDelete && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    setOpen(false)
                    setShowDeleteModal(true)
                  }}
                  className="h-8 w-8 text-slate-400 hover:text-red-400 hover:bg-red-950"
                  title={type === 'category' ? 'Delete category' : 'Delete group'}
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              )}

              <div className="flex-1" />

              <Button size="sm" variant="ghost" onClick={handleCancel} disabled={isUpdating}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleSave}
                disabled={!newName.trim() || newName === item.name || isUpdating}
              >
                {isUpdating ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin mr-1.5" />
                    Saving...
                  </>
                ) : (
                  'Save'
                )}
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>

      {type === 'category' && (
        <DeleteCategoryModal
          category={categoryForModal}
          open={showDeleteModal}
          onOpenChange={setShowDeleteModal}
        />
      )}

      {type === 'group' && (
        <DeleteCategoryGroupModal
          group={groupForModal}
          open={showDeleteModal}
          onOpenChange={setShowDeleteModal}
        />
      )}
    </>
  )
}
