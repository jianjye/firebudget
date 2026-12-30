import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronsUpDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/Modal'
import {
  Combobox,
  ComboboxContent,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
} from '@/components/ui/combobox'
import { CurrencyInput } from '@/components/ui/currency-input'
import { LoadingSpinner } from '@/components/ui/loading-states'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAccounts } from '@/hooks/useAccounts'
import { useCategoryGroups, useCategoryMutations, type CategoryGroupWithCategories } from '@/hooks/useCategories'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { parseNormalizedAmountToMinor } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { Account, AccountType, Category, CreateAccountInput } from '@/types'
import { toast } from 'sonner'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface AccountFormModalProps {
  open: boolean
  onClose: () => void
  /** When present, the modal renders in edit mode. */
  account?: Account
}

const ACCOUNT_TYPE_OPTIONS: { value: AccountType; label: string; help: string }[] = [
  { value: 'cash', label: 'Cash', help: 'Checking, savings, cash on hand.' },
  { value: 'credit', label: 'Credit', help: 'Credit cards and lines of credit.' },
  { value: 'loan', label: 'Loan', help: 'Mortgages, car loans, student loans.' },
  { value: 'tracking', label: 'Tracking', help: 'Investment, property, other assets.' },
]

const CREATE_TRANSFER_CATEGORY_VALUE = '__create_transfer_category__'

const REQUIRES_TRANSFER_CATEGORY: AccountType[] = ['loan', 'tracking']

function transferCategoryCopy(accountType: AccountType) {
  if (accountType === 'loan') {
    return {
      label: 'Payment Category',
      helper: 'Payments to this loan will be budgeted against this category.',
      lockedHelper: 'Payment category cannot be changed after creation.',
      missingError: 'Loan accounts require a payment category.',
      preferredGroupName: 'Debt Payments',
      fallbackCategoryName: 'Loan Payment',
      suggestedCategorySuffix: 'Payment',
    }
  }

  return {
    label: 'Contribution Category',
    helper: 'Transfers to or from this account will use this budget category.',
    lockedHelper: 'Contribution category cannot be changed after creation.',
    missingError: 'Tracking accounts require a contribution category.',
    preferredGroupName: 'Investments',
    fallbackCategoryName: 'Tracking Contributions',
    suggestedCategorySuffix: 'Contributions',
  }
}

function normalizeName(value: string) {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function suggestedCategoryName(accountType: AccountType, accountName: string) {
  const copy = transferCategoryCopy(accountType)
  const trimmedName = accountName.trim()
  return trimmedName ? `${trimmedName} ${copy.suggestedCategorySuffix}` : copy.fallbackCategoryName
}

function visibleUserGroups(groups: CategoryGroupWithCategories[]) {
  return groups
    .filter((group) => !group.is_hidden && !group.is_system_category_group)
    .map((group) => ({
      ...group,
      categories: group.categories.filter((category) => !category.is_hidden && !category.is_system_category),
    }))
}

function findMatchingGroup(groups: CategoryGroupWithCategories[], groupName: string) {
  const normalizedGroupName = normalizeName(groupName)
  return groups.find((group) => normalizeName(group.name) === normalizedGroupName)
}

function findMatchingCategory(group: CategoryGroupWithCategories | undefined, categoryName: string) {
  if (!group) return undefined
  const normalizedCategoryName = normalizeName(categoryName)
  return group.categories.find((category) => normalizeName(category.name) === normalizedCategoryName)
}

interface SelectedCategoryOption {
  id: string
  label: string
}

interface TransferCategoryPickerProps {
  accountType: AccountType
  accountName: string
  groups: CategoryGroupWithCategories[]
  isLoading: boolean
  value: string
  onChange: (categoryId: string) => void
}

function TransferCategoryPicker({
  accountType,
  accountName,
  groups,
  isLoading,
  value,
  onChange,
}: TransferCategoryPickerProps) {
  const { createCategory, isCreatingCategory } = useCategoryMutations()
  const copy = transferCategoryCopy(accountType)
  const portalContainerRef = useRef<HTMLDivElement>(null)
  const keepOpenForCreateRef = useRef(false)
  const selectableGroups = useMemo(() => visibleUserGroups(groups), [groups])
  const [localSelectedOption, setLocalSelectedOption] = useState<SelectedCategoryOption | null>(null)
  const selectedOption = useMemo(() => {
    for (const group of selectableGroups) {
      const category = group.categories.find((item) => item.id === value)
      if (category) return { group, category, label: `${group.name} / ${category.name}` }
    }
    return localSelectedOption?.id === value ? localSelectedOption : null
  }, [localSelectedOption, selectableGroups, value])

  const defaultGroupId = useMemo(() => {
    const preferredGroup = findMatchingGroup(selectableGroups, copy.preferredGroupName)
    return preferredGroup?.id ?? selectableGroups[0]?.id ?? ''
  }, [copy.preferredGroupName, selectableGroups])

  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [search, setSearch] = useState('')
  const [categoryName, setCategoryName] = useState(() => suggestedCategoryName(accountType, accountName))
  const [groupId, setGroupId] = useState(defaultGroupId)
  const [categoryNameEdited, setCategoryNameEdited] = useState(false)
  const [groupIdEdited, setGroupIdEdited] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && keepOpenForCreateRef.current) {
      keepOpenForCreateRef.current = false
      setOpen(true)
      return
    }

    keepOpenForCreateRef.current = false
    setOpen(nextOpen)
  }

  useEffect(() => {
    setGroupId((currentGroupId) => {
      const currentGroupExists = selectableGroups.some((group) => group.id === currentGroupId)
      if (groupIdEdited && currentGroupExists) return currentGroupId
      return defaultGroupId
    })
  }, [defaultGroupId, groupIdEdited, selectableGroups])

  useEffect(() => {
    if (!categoryNameEdited) {
      setCategoryName(suggestedCategoryName(accountType, accountName))
    }
  }, [accountName, accountType, categoryNameEdited])

  useEffect(() => {
    if (!open) {
      setCreating(false)
      setCreateError(null)
      setSearch('')
      setGroupIdEdited(false)
    }
  }, [open])

  const beginCreate = () => {
    keepOpenForCreateRef.current = true
    window.setTimeout(() => {
      keepOpenForCreateRef.current = false
    }, 0)
    setOpen(true)
    setCreating(true)
    setCreateError(null)
    if (!groupIdEdited) {
      setGroupId(defaultGroupId)
    }
    if (!categoryNameEdited) {
      setCategoryName(search.trim() || suggestedCategoryName(accountType, accountName))
    }
  }

  const selectCategory = (group: Pick<CategoryGroupWithCategories, 'name'>, category: Pick<Category, 'id' | 'name'>) => {
    setLocalSelectedOption({ id: category.id, label: `${group.name} / ${category.name}` })
    onChange(category.id)
    setOpen(false)
  }

  const categoryOptionById = useMemo(() => {
    const options = new Map<string, { group: Pick<CategoryGroupWithCategories, 'name'>; category: Pick<Category, 'id' | 'name'> }>()
    for (const group of selectableGroups) {
      for (const category of group.categories) {
        options.set(category.id, { group, category })
      }
    }
    return options
  }, [selectableGroups])
  const comboboxItems = useMemo(
    () => [
      ...categoryOptionById.keys(),
      ...(selectableGroups.length > 0 ? [CREATE_TRANSFER_CATEGORY_VALUE] : []),
    ],
    [categoryOptionById, selectableGroups.length],
  )

  const handleValueChange = (nextValue: string | null) => {
    if (!nextValue) return
    if (nextValue === CREATE_TRANSFER_CATEGORY_VALUE) {
      beginCreate()
      return
    }
    const option = categoryOptionById.get(nextValue)
    if (!option) return
    selectCategory(option.group, option.category)
  }

  const handleCreate = async () => {
    const trimmedCategoryName = categoryName.trim()
    const selectedGroup = selectableGroups.find((group) => group.id === groupId)

    if (!trimmedCategoryName) {
      setCreateError('Category name is required.')
      return
    }
    if (!selectedGroup) {
      setCreateError('Select a category group.')
      return
    }

    setCreateError(null)

    try {
      const existingCategory = findMatchingCategory(selectedGroup, trimmedCategoryName)
      if (existingCategory) {
        selectCategory(selectedGroup, existingCategory)
        return
      }

      const category = await createCategory({ name: trimmedCategoryName, group_id: selectedGroup.id })
      selectCategory(selectedGroup, category)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create category.')
    }
  }

  const selectedCreateGroup = useMemo(
    () => selectableGroups.find((group) => group.id === groupId),
    [groupId, selectableGroups],
  )
  const isCreating = isCreatingCategory
  const handleCreateFieldKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return

    event.preventDefault()
    event.stopPropagation()
    if (!isCreating) {
      void handleCreate()
    }
  }
  const hasSelectableCategories = selectableGroups.some((group) => group.categories.length > 0)
  const normalizedSearch = normalizeName(search)
  const filteredGroups = useMemo(() => {
    if (!normalizedSearch) return selectableGroups

    return selectableGroups
      .map((group) => ({
        ...group,
        categories: group.categories.filter((category) =>
          normalizeName(`${group.name} ${category.name}`).includes(normalizedSearch),
        ),
      }))
      .filter((group) => group.categories.length > 0)
  }, [normalizedSearch, selectableGroups])
  const hasFilteredCategories = filteredGroups.length > 0
  const buttonAriaLabel = isLoading ? `${copy.label} is loading` : copy.label
  const triggerLabel = selectedOption?.label ?? (isLoading ? 'Loading categories…' : 'Select a category...')

  return (
    <div ref={portalContainerRef}>
      <Combobox
        open={open}
        onOpenChange={handleOpenChange}
        value={value || null}
        onValueChange={handleValueChange}
        inputValue={search}
        onInputValueChange={setSearch}
        items={comboboxItems}
        filter={null}
        disabled={isLoading}
      >
        <ComboboxTrigger
          type="button"
          aria-label={buttonAriaLabel}
          disabled={isLoading}
          className={cn(
            'border-slate-700 bg-slate-950 text-slate-100 transition-colors focus:border-purple-600',
            isLoading
              ? 'cursor-not-allowed text-slate-400'
              : 'cursor-pointer hover:border-slate-700 hover:bg-slate-900',
          )}
        >
          <span className={cn('truncate', !selectedOption && !isLoading && 'text-slate-400')}>
            {triggerLabel}
          </span>
          {isLoading ? <LoadingSpinner size="sm" /> : <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 text-slate-400" />}
        </ComboboxTrigger>
        <ComboboxContent
          container={portalContainerRef}
          align="start"
          className="min-w-0 max-w-[var(--anchor-width)] border-slate-600 bg-slate-900 text-slate-100 shadow-xl"
        >
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 p-4 text-sm text-slate-400">
              <LoadingSpinner size="sm" />
              <span>Loading categories…</span>
            </div>
          ) : creating ? (
            <div className="space-y-3 bg-slate-900 p-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1" htmlFor="transfer-category-name">
                  Category
                </label>
                <input
                  {...TEXT_ASSIST_OFF}
                  id="transfer-category-name"
                  value={categoryName}
                  onChange={(event) => {
                    setCategoryName(event.target.value)
                    setCategoryNameEdited(true)
                  }}
                  onKeyDown={handleCreateFieldKeyDown}
                  aria-label={`${copy.label} Name`}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-purple-600"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1" htmlFor="transfer-category-group">
                  Group
                </label>
                <Select
                  value={groupId}
                  onValueChange={(nextGroupId) => {
                    setGroupId(nextGroupId)
                    setGroupIdEdited(true)
                  }}
                  disabled={isCreating || selectableGroups.length === 0}
                >
                  <SelectTrigger
                    id="transfer-category-group"
                    aria-label={`${copy.label} Group`}
                    className="border-slate-700 bg-slate-950 text-slate-100 disabled:text-slate-400"
                  >
                    <SelectValue placeholder="No category groups available" />
                  </SelectTrigger>
                  <SelectContent
                    portalled={false}
                    className="border-slate-700 bg-slate-900 text-slate-100 shadow-xl"
                  >
                    {selectableGroups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {createError && <div className="text-xs text-red-400">{createError}</div>}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="cursor-pointer rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-900"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleCreate}
                  disabled={isCreating || !selectedCreateGroup}
                  className="cursor-pointer rounded-md bg-purple-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-purple-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isCreating ? 'Creating...' : 'Create category'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <ComboboxInput
                placeholder="Search categories..."
                className="border-slate-700 text-slate-100 placeholder:text-slate-400"
              />
              <ComboboxList className="max-h-64 py-0.5">
                {selectableGroups.length === 0 && (
                  <div className="px-3 py-4 text-sm text-slate-400">
                    No category groups available.
                  </div>
                )}
                {selectableGroups.length > 0 && !hasSelectableCategories && (
                  <div className="px-3 py-4 text-sm text-slate-400">
                    No budget categories yet.
                  </div>
                )}
                {hasSelectableCategories && !hasFilteredCategories && (
                  <div className="px-3 py-4 text-sm text-slate-400">
                    No matching categories.
                  </div>
                )}
                {filteredGroups.map((group) => (
                  group.categories.length > 0 && (
                    <ComboboxGroup key={group.id} className="px-0.5 py-0.5">
                      <ComboboxLabel className="px-2 py-1 text-[10px] uppercase tracking-[0.08em] text-slate-400">
                        {group.name}
                      </ComboboxLabel>
                      {group.categories.map((category: Category) => (
                        <ComboboxItem
                          key={category.id}
                          value={category.id}
                          className="cursor-pointer px-2 py-1 text-sm text-slate-300 hover:bg-slate-700 data-[highlighted]:bg-slate-700 data-[selected]:bg-slate-700"
                        >
                          <span>{category.name}</span>
                        </ComboboxItem>
                      ))}
                    </ComboboxGroup>
                  )
                ))}
                {selectableGroups.length > 0 && (
                  <>
                    <ComboboxSeparator />
                    <ComboboxGroup className="px-0.5 py-0.5">
                      <ComboboxItem
                        value={CREATE_TRANSFER_CATEGORY_VALUE}
                        className="cursor-pointer px-2 py-1 text-sm text-slate-300 hover:bg-slate-700 data-[highlighted]:bg-slate-700 data-[selected]:bg-slate-700"
                      >
                        <Plus className="h-4 w-4" />
                        <span>Create category...</span>
                      </ComboboxItem>
                    </ComboboxGroup>
                  </>
                )}
              </ComboboxList>
            </>
          )}
        </ComboboxContent>
      </Combobox>
      <p className="mt-1 text-xs text-slate-400">{copy.helper}</p>
    </div>
  )
}

export function AccountFormModal({ open, onClose, account }: AccountFormModalProps) {
  const { createAccount, updateAccount, isCreating, isUpdating } = useAccounts()
  const { groups: allGroups, isLoading: isLoadingCategoryGroups } = useCategoryGroups(true)
  const { minorUnit, numberFormat } = useLedgerFormat()

  const isEdit = !!account

  const [name, setName] = useState('')
  const [accountType, setAccountType] = useState<AccountType>('cash')
  const [transferCategoryId, setTransferCategoryId] = useState<string>('')
  const [openingBalance, setOpeningBalance] = useState<string>('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    if (account) {
      setName(account.name)
      setAccountType(account.account_type)
      setTransferCategoryId(account.transfer_category_id ?? '')
      setOpeningBalance('')
    } else {
      setName('')
      setAccountType('cash')
      setTransferCategoryId('')
      setOpeningBalance('')
    }
    setError(null)
  }, [open, account])

  const needsTransferCategory = REQUIRES_TRANSFER_CATEGORY.includes(accountType)
  const categoryCopy = transferCategoryCopy(accountType)

  const lockedTransferCategoryLabel = useMemo(() => {
    for (const group of allGroups) {
      const category = group.categories.find((item) => item.id === transferCategoryId)
      if (category) return `${group.name} / ${category.name}`
    }
    return '—'
  }, [allGroups, transferCategoryId])

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)

    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Account name is required.')
      return
    }
    if (needsTransferCategory && !transferCategoryId) {
      setError(categoryCopy.missingError)
      return
    }

    if (isEdit) {
      try {
        await updateAccount({ id: account!.id, data: { name: trimmedName } })
        toast.success('Account updated.')
        onClose()
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to update account.')
      }
      return
    }

    const openingMinor = parseNormalizedAmountToMinor(openingBalance, minorUnit)
    if (openingMinor === null) {
      setError('Opening balance must be a number.')
      return
    }

    const input: CreateAccountInput = {
      name: trimmedName,
      account_type: accountType,
      transfer_category_id: needsTransferCategory ? transferCategoryId : undefined,
      opening_balance_minor: openingMinor,
    }

    try {
      await createAccount(input)
      toast.success('Account created.')
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create account.')
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={isEdit ? 'Edit Account' : 'New Account'}>
      <form onSubmit={submit} className="space-y-4">
        <label className="block">
          <span className="block text-sm font-medium text-slate-100 mb-2">Name</span>
          <input
            {...TEXT_ASSIST_OFF}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-10 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-purple-600"
            autoFocus
            aria-label="Account Name"
          />
        </label>

        <div>
          <span className="block text-sm font-medium text-slate-100 mb-2">Type</span>
          {isEdit ? (
            <div className="rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-400">
              {ACCOUNT_TYPE_OPTIONS.find((o) => o.value === account!.account_type)?.label ?? account!.account_type}
              <span className="block text-xs text-slate-400 mt-1">Account type cannot be changed after creation.</span>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {ACCOUNT_TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={accountType === opt.value}
                  onClick={() => setAccountType(opt.value)}
                  className={`cursor-pointer text-left px-3 py-2 rounded-md border transition-colors ${
                    accountType === opt.value
                      ? 'border-purple-600 bg-purple-950 text-slate-100'
                      : 'border-slate-700 bg-slate-950 text-slate-100 hover:bg-slate-900'
                  }`}
                >
                  <div className="text-sm font-medium">{opt.label}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{opt.help}</div>
                </button>
              ))}
            </div>
          )}
        </div>

        {needsTransferCategory && (
          <div className="block">
            <span className="block text-sm font-medium text-slate-100 mb-2">{categoryCopy.label}</span>
            {isEdit ? (
              <div className="rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-400">
                {lockedTransferCategoryLabel}
                <span className="block text-xs text-slate-400 mt-1">{categoryCopy.lockedHelper}</span>
              </div>
            ) : (
              <TransferCategoryPicker
                accountType={accountType}
                accountName={name}
                groups={allGroups}
                isLoading={isLoadingCategoryGroups}
                value={transferCategoryId}
                onChange={setTransferCategoryId}
              />
            )}
          </div>
        )}

        {!isEdit && (
          <label className="block">
            <span className="block text-sm font-medium text-slate-100 mb-2">Opening Balance</span>
            <CurrencyInput
              value={openingBalance}
              onValueChange={setOpeningBalance}
              placeholder={minorUnit === 0 ? '0' : `0.${'0'.repeat(minorUnit)}`}
              className="h-10 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-purple-600"
              minorUnit={minorUnit}
              numberFormat={numberFormat}
              aria-label="Opening Balance"
            />
          </label>
        )}

        {error && <div className="text-sm text-red-400">{error}</div>}

        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={isCreating || isUpdating}
            className="bg-purple-700 text-white hover:bg-purple-600"
          >
            {isEdit ? (isUpdating ? 'Saving…' : 'Save') : isCreating ? 'Creating…' : 'Create'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
