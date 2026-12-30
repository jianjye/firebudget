import { createPortal } from 'react-dom'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowRightLeft, ChevronRight, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useAccounts } from '@/hooks/useAccounts'
import { usePayeeLastCategoryLookup, usePayeeSuggestions } from '@/hooks/useTransactions'
import { isGeneratedTransferPayee } from '@/lib/transferUtils'
import { focusAdjacentRowField } from '@/lib/rowFocus'
import { cn, sortAccountsByName } from '@/lib/utils'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface PayeeCellEditableProps {
  value: string
  onChange: (value: string, isTransfer?: boolean, toAccountId?: string) => void
  error?: string
  disabled?: boolean
  autoFocus?: boolean
  currentAccountId?: string
  transferDirection?: 'inflow' | 'outflow'
  amount?: number
  onEnterSave?: () => void
  onEscapeCancel?: () => void
  transferMode?: 'flexible' | 'regular-only' | 'transfer-only'
  /** Called with the category last used for a known payee once that payee is chosen or typed. */
  onPayeeCategory?: (payee: string, categoryId: string) => void
}

const MAIN_MENU_MIN_WIDTH = 220
const TRANSFER_FLYOUT_WIDTH = 224
const RECENT_PAYEE_LIMIT = 5

type MenuItem =
  | { kind: 'typed' }
  | { kind: 'payee'; payee: string }
  | { kind: 'transfer-match'; accountId: string; accountName: string }
  | { kind: 'transfer' }
  | { kind: 'not-transfer' }

const ACTIVE_ITEM_CLASS = 'bg-slate-700 text-slate-100'

export function PayeeCellEditable({
  value,
  onChange,
  error,
  disabled = false,
  autoFocus = false,
  currentAccountId,
  transferDirection: _transferDirection = 'outflow',
  amount: _amount,
  onEnterSave,
  onEscapeCancel,
  transferMode = 'flexible',
  onPayeeCategory,
}: PayeeCellEditableProps) {
  const [inputValue, setInputValue] = useState(value)
  const [showDropdown, setShowDropdown] = useState(false)
  const [dropdownStyle, setDropdownStyle] = useState<CSSProperties>({})
  const [flyoutSide, setFlyoutSide] = useState<'left' | 'right'>('right')
  const [showTransferFlyout, setShowTransferFlyout] = useState(false)
  const [hasUserEditedInput, setHasUserEditedInput] = useState(false)
  // Keyboard highlight: index into the main menu, and into the transfer accounts once inside the flyout.
  const [activeIndex, setActiveIndex] = useState(-1)
  const [activeTransferIndex, setActiveTransferIndex] = useState(-1)
  const menuId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const { accounts = [] } = useAccounts()
  const allowRegularPayees = transferMode !== 'transfer-only'
  const allowTransferSelection = transferMode !== 'regular-only'

  const transferAccounts = useMemo(
    () => sortAccountsByName(accounts.filter(
      (account) =>
        allowTransferSelection &&
        account.id !== currentAccountId &&
        !account.is_closed,
    )),
    [accounts, allowTransferSelection, currentAccountId],
  )
  const isCurrentTransfer = isGeneratedTransferPayee(inputValue)
  const typedPayee = inputValue.trim()
  const suggestionSearch = hasUserEditedInput && !isCurrentTransfer ? typedPayee : ''
  const { data: payeeSuggestions = [] } = usePayeeSuggestions(suggestionSearch, {
    enabled: allowRegularPayees && !disabled && showDropdown,
    limit: RECENT_PAYEE_LIMIT + 1,
  })
  const lookUpPayeeCategory = usePayeeLastCategoryLookup()
  // Asks the ledger directly rather than the menu, so a fast Tab or a payee outside the
  // visible suggestions still finds its category.
  const reportPayeeCategory = useCallback((payee: string) => {
    if (!onPayeeCategory || !payee.trim()) return
    lookUpPayeeCategory(payee)
      .then((categoryId) => { if (categoryId) onPayeeCategory(payee, categoryId) })
      .catch(() => {})
  }, [lookUpPayeeCategory, onPayeeCategory])
  const suggestionPayees = useMemo(
    () => payeeSuggestions.map((suggestion) => suggestion.payee),
    [payeeSuggestions],
  )
  const visibleRecentPayees = useMemo(() => {
    return suggestionPayees
      .filter((payee) => payee.trim() && !isGeneratedTransferPayee(payee))
      .filter((payee) => payee !== typedPayee)
      .slice(0, RECENT_PAYEE_LIMIT)
  }, [suggestionPayees, typedPayee])
  const showTypedPayeeAction =
    allowRegularPayees &&
    typedPayee.length > 0 &&
    !isCurrentTransfer &&
    !suggestionPayees.some((payee) => payee.toLowerCase() === typedPayee.toLowerCase())
  const payeeSectionLabel = hasUserEditedInput && typedPayee ? 'Matching payees' : 'Recent payees'
  // Typing an account name surfaces it as a transfer right in the list, without opening the flyout.
  const matchingTransferAccounts = useMemo(() => {
    const needle = typedPayee.toLowerCase()
    if (!needle || !hasUserEditedInput || isCurrentTransfer) return []
    return transferAccounts.filter((account) => account.name.toLowerCase().includes(needle))
  }, [hasUserEditedInput, isCurrentTransfer, transferAccounts, typedPayee])
  const menuItems = useMemo<MenuItem[]>(() => [
    ...(showTypedPayeeAction ? [{ kind: 'typed' as const }] : []),
    ...(allowRegularPayees ? visibleRecentPayees.map((payee) => ({ kind: 'payee' as const, payee })) : []),
    ...matchingTransferAccounts.map((account) => ({
      kind: 'transfer-match' as const,
      accountId: account.id,
      accountName: account.name,
    })),
    ...(transferAccounts.length > 0 ? [{ kind: 'transfer' as const }] : []),
    ...(isCurrentTransfer && transferMode === 'flexible' ? [{ kind: 'not-transfer' as const }] : []),
  ], [allowRegularPayees, isCurrentTransfer, matchingTransferAccounts, showTypedPayeeAction, transferAccounts.length, transferMode, visibleRecentPayees])
  const activeItem = menuItems[activeIndex]
  const isInTransferFlyout = activeTransferIndex >= 0
  const itemId = (index: number) => `${menuId}-item-${index}`
  const transferItemId = (index: number) => `${menuId}-transfer-${index}`
  const activeDescendant = isInTransferFlyout
    ? transferItemId(activeTransferIndex)
    : activeIndex >= 0 ? itemId(activeIndex) : undefined
  const hasDropdownContent =
    (allowRegularPayees && visibleRecentPayees.length > 0) ||
    transferAccounts.length > 0 ||
    (transferMode === 'flexible' && isCurrentTransfer) ||
    showTypedPayeeAction

  const updateDropdownPosition = useCallback(() => {
    if (!inputRef.current) return

    const inputRect = inputRef.current.getBoundingClientRect()
    const viewport = window.innerHeight
    const gap = 8
    const padding = 16
    const spaceBelow = viewport - inputRect.bottom - padding
    const spaceAbove = inputRect.top - padding
    const positionAbove = spaceBelow < 120 && spaceAbove > spaceBelow
    const menuWidth = Math.max(inputRect.width, MAIN_MENU_MIN_WIDTH)
    const left = Math.min(inputRect.left, window.innerWidth - menuWidth - padding)
    const canOpenRight = left + menuWidth + gap + TRANSFER_FLYOUT_WIDTH <= window.innerWidth - padding

    setFlyoutSide(canOpenRight ? 'right' : 'left')

    setDropdownStyle({
      position: 'fixed',
      left: Math.max(padding, left),
      width: menuWidth,
      zIndex: 1000,
      ...(positionAbove
        ? { bottom: viewport - inputRect.top + gap }
        : { top: inputRect.bottom + gap }),
    })
  }, [])

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [autoFocus])

  useEffect(() => {
    setInputValue(value)
  }, [value])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current && !dropdownRef.current.contains(event.target as Node) &&
        inputRef.current && !inputRef.current.contains(event.target as Node)
      ) {
        setShowDropdown(false)
      }
    }

    const handleScroll = () => {
      if (showDropdown) {
        updateDropdownPosition()
      }
    }

    if (showDropdown) {
      document.addEventListener('mousedown', handleClickOutside)
      window.addEventListener('scroll', handleScroll, true)
      return () => {
        document.removeEventListener('mousedown', handleClickOutside)
        window.removeEventListener('scroll', handleScroll, true)
      }
    }

    return undefined
  }, [showDropdown, updateDropdownPosition])

  useEffect(() => {
    if (showDropdown) {
      updateDropdownPosition()
    } else {
      setShowTransferFlyout(false)
      setActiveIndex(-1)
      setActiveTransferIndex(-1)
    }
  }, [showDropdown, updateDropdownPosition])

  useEffect(() => {
    if (activeDescendant) document.getElementById(activeDescendant)?.scrollIntoView({ block: 'nearest' })
  }, [activeDescendant])

  const setKeyboardActiveIndex = useCallback((index: number) => {
    setActiveIndex(index)
    setActiveTransferIndex(-1)
    // Landing on "Transfer to account" opens its account list, as hovering does.
    setShowTransferFlyout(menuItems[index]?.kind === 'transfer')
  }, [menuItems])

  const handleInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = event.target.value
    setHasUserEditedInput(true)
    setInputValue(newValue)
    setActiveIndex(-1)
    setActiveTransferIndex(-1)
    setShowDropdown(true)
    onChange(newValue, false)
  }, [onChange])

  const handleInputBlur = useCallback((event: React.FocusEvent<HTMLInputElement>) => {
    // Tabbing away closes the menu; clicks inside it keep focus on the input.
    if (!dropdownRef.current?.contains(event.relatedTarget as Node | null)) {
      setShowDropdown(false)
    }

    const trimmedValue = inputValue.trim()
    if (trimmedValue !== inputValue) {
      setInputValue(trimmedValue)
      onChange(trimmedValue, false)
    }
    // Tabbing away from a typed name that matches a known payee counts as choosing it.
    if (hasUserEditedInput && !isCurrentTransfer) reportPayeeCategory(trimmedValue)
  }, [hasUserEditedInput, inputValue, isCurrentTransfer, onChange, reportPayeeCategory])

  const moveToNextField = useCallback((direction: 1 | -1 = 1) => {
    // Wait for the row to re-render: picking a transfer turns Category into a read-only cell,
    // so the next field is only known after that (Memo instead of Category).
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (input?.isConnected) focusAdjacentRowField(input, direction)
    })
  }, [])

  const handleAccountSelect = useCallback((accountId: string, direction: 1 | -1 = 1) => {
    const selectedAccount = accounts.find((account) => account.id === accountId)
    if (!selectedAccount) return

    const transferPayeeName = `Transfer: ${selectedAccount.name}`
    setInputValue(transferPayeeName)
    setHasUserEditedInput(false)
    onChange(transferPayeeName, true, accountId)
    setShowDropdown(false)
    moveToNextField(direction)
  }, [accounts, moveToNextField, onChange])

  const handlePayeeSelect = useCallback((payee: string, direction: 1 | -1 = 1) => {
    setInputValue(payee)
    setHasUserEditedInput(false)
    onChange(payee, false)
    reportPayeeCategory(payee)
    setShowDropdown(false)
    moveToNextField(direction)
  }, [moveToNextField, onChange, reportPayeeCategory])

  const handleUseTypedPayee = useCallback((direction: 1 | -1 = 1) => {
    if (!typedPayee) return

    setInputValue(typedPayee)
    setHasUserEditedInput(false)
    onChange(typedPayee, false)
    reportPayeeCategory(typedPayee)
    setShowDropdown(false)
    moveToNextField(direction)
  }, [moveToNextField, onChange, reportPayeeCategory, typedPayee])

  const handleNotTransfer = useCallback(() => {
    setInputValue('')
    setHasUserEditedInput(false)
    onChange('', false)
    setShowDropdown(true)
    setShowTransferFlyout(false)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [onChange])

  const activateItem = useCallback((item: MenuItem) => {
    if (item.kind === 'typed') handleUseTypedPayee()
    else if (item.kind === 'payee') handlePayeeSelect(item.payee)
    else if (item.kind === 'transfer-match') handleAccountSelect(item.accountId)
    else if (item.kind === 'not-transfer') handleNotTransfer()
    else {
      setShowTransferFlyout(true)
      setActiveTransferIndex(0)
    }
  }, [handleAccountSelect, handleNotTransfer, handlePayeeSelect, handleUseTypedPayee])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    const menuOpen = showDropdown && !disabled && hasDropdownContent

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!menuOpen) {
        setShowDropdown(true)
        return
      }
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (isInTransferFlyout) {
        setActiveTransferIndex((index) => Math.min(Math.max(index + step, 0), transferAccounts.length - 1))
      } else {
        // The list wraps: ArrowUp from the input jumps to the bottom ("Transfer to account") and
        // ArrowDown from the bottom returns to the top. ArrowUp from the first item returns to the input.
        const lastIndex = menuItems.length - 1
        const nextIndex = activeIndex === -1 && step === -1
          ? lastIndex
          : activeIndex === lastIndex && step === 1
            ? 0
            : Math.min(Math.max(activeIndex + step, -1), lastIndex)
        setKeyboardActiveIndex(nextIndex)
      }
      return
    }

    if (event.key === 'ArrowRight' && menuOpen && activeItem?.kind === 'transfer' && !isInTransferFlyout) {
      event.preventDefault()
      setShowTransferFlyout(true)
      setActiveTransferIndex(0)
      return
    }

    if (event.key === 'ArrowLeft' && isInTransferFlyout) {
      event.preventDefault()
      setActiveTransferIndex(-1)
      return
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      if (menuOpen && isInTransferFlyout) {
        const account = transferAccounts[activeTransferIndex]
        if (account) handleAccountSelect(account.id)
      } else if (menuOpen && activeItem) {
        activateItem(activeItem)
      } else {
        onEnterSave?.()
      }
      return
    }

    if (event.key === 'Tab' && menuOpen) {
      // Tab accepts the highlighted payee or transfer account, like Enter, then moves on in the Tab direction.
      const direction = event.shiftKey ? -1 : 1
      const account = isInTransferFlyout ? transferAccounts[activeTransferIndex] : undefined
      if (account) {
        event.preventDefault()
        handleAccountSelect(account.id, direction)
      } else if (!isInTransferFlyout && activeItem?.kind === 'payee') {
        event.preventDefault()
        handlePayeeSelect(activeItem.payee, direction)
      } else if (!isInTransferFlyout && activeItem?.kind === 'transfer-match') {
        event.preventDefault()
        handleAccountSelect(activeItem.accountId, direction)
      } else if (!isInTransferFlyout && activeItem?.kind === 'typed') {
        event.preventDefault()
        handleUseTypedPayee(direction)
      }
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      // Back out one level at a time: account list, then the highlight, then the row.
      if (isInTransferFlyout) setActiveTransferIndex(-1)
      else if (activeIndex >= 0) setKeyboardActiveIndex(-1)
      else onEscapeCancel?.()
    }
  }, [activateItem, activeIndex, activeItem, activeTransferIndex, disabled, handleAccountSelect, handlePayeeSelect, handleUseTypedPayee, hasDropdownContent, isInTransferFlyout, menuItems.length, onEnterSave, onEscapeCancel, setKeyboardActiveIndex, showDropdown, transferAccounts])

  const handleMenuMouseDown = useCallback((event: React.MouseEvent) => {
    event.preventDefault()
  }, [])

  return (
    <div className="relative w-full min-w-0 space-y-1">
      <div className="relative">
        <Input
          ref={inputRef}
          {...TEXT_ASSIST_OFF}
          type="text"
          value={inputValue}
          onChange={handleInputChange}
          onBlur={handleInputBlur}
          onKeyDown={handleKeyDown}
          onFocus={() => setShowDropdown(true)}
          role="combobox"
          aria-expanded={showDropdown && !disabled && hasDropdownContent}
          aria-controls={menuId}
          aria-activedescendant={activeDescendant}
          placeholder="Type name or select transfer below"
          className={`text-sm h-8 w-full px-1.5 focus-visible:ring-offset-0 ${isCurrentTransfer ? 'pr-7 text-purple-100' : ''} ${
            error ? 'border-red-500 bg-red-950 text-red-400' : ''
          }`}
          disabled={disabled}
          readOnly={transferMode === 'transfer-only'}
          maxLength={255}
        />

        {isCurrentTransfer && !disabled && transferMode === 'flexible' && (
          <button
            type="button"
            aria-label="Convert transfer to regular transaction"
            tabIndex={-1}
            className="absolute right-1 top-1/2 flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-slate-500 hover:bg-slate-700 hover:text-slate-100"
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleNotTransfer}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        {showDropdown && !disabled && hasDropdownContent && createPortal(
          <div
            ref={dropdownRef}
            id={menuId}
            role="listbox"
            style={dropdownStyle}
            className="rounded-md border border-slate-600 bg-slate-900 shadow-xl overflow-visible"
            onMouseLeave={() => {
              if (!isInTransferFlyout) setKeyboardActiveIndex(-1)
            }}
            onMouseDown={handleMenuMouseDown}
          >
            <div className="p-1">
              {showTypedPayeeAction && (
                <div className={visibleRecentPayees.length > 0 || transferAccounts.length > 0 || isCurrentTransfer ? 'border-b border-slate-700 pb-1 mb-1' : ''}>
                  <button
                    type="button"
                    id={itemId(0)}
                    role="option"
                    aria-selected={activeIndex === 0}
                    tabIndex={-1}
                    className={cn(
                      'w-full cursor-pointer rounded-sm px-2 py-1 text-left text-sm text-slate-300 hover:bg-slate-700 hover:text-slate-100 focus:bg-slate-700 focus:text-slate-100 focus:outline-none',
                      activeIndex === 0 && ACTIVE_ITEM_CLASS,
                    )}
                    onMouseEnter={() => setKeyboardActiveIndex(0)}
                    onClick={() => handleUseTypedPayee()}
                  >
                    Use typed payee: <span className="text-slate-100">{typedPayee}</span>
                  </button>
                </div>
              )}

              {allowRegularPayees && visibleRecentPayees.length > 0 && (
                <div className={transferAccounts.length > 0 || showTypedPayeeAction || isCurrentTransfer ? 'border-b border-slate-700 pb-1 mb-1' : ''}>
                  <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">
                    {payeeSectionLabel}
                  </div>
                  {visibleRecentPayees.map((payee) => {
                    const index = menuItems.findIndex((item) => item.kind === 'payee' && item.payee === payee)
                    return (
                      <button
                        key={payee}
                        type="button"
                        id={itemId(index)}
                        role="option"
                        aria-selected={activeIndex === index}
                        tabIndex={-1}
                        className={cn(
                          'w-full cursor-pointer rounded-sm px-2 py-1 text-left text-sm text-slate-300 hover:bg-slate-700 hover:text-slate-100 focus:bg-slate-700 focus:text-slate-100 focus:outline-none',
                          activeIndex === index && ACTIVE_ITEM_CLASS,
                        )}
                        onMouseEnter={() => setKeyboardActiveIndex(index)}
                        onClick={() => handlePayeeSelect(payee)}
                      >
                        {payee}
                      </button>
                    )
                  })}
                </div>
              )}

              {matchingTransferAccounts.length > 0 && (
                <div className="border-b border-slate-700 pb-1 mb-1">
                  <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">
                    Transfers
                  </div>
                  {matchingTransferAccounts.map((account) => {
                    const index = menuItems.findIndex((item) => item.kind === 'transfer-match' && item.accountId === account.id)
                    return (
                      <button
                        key={account.id}
                        type="button"
                        id={itemId(index)}
                        role="option"
                        aria-selected={activeIndex === index}
                        tabIndex={-1}
                        className={cn(
                          'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-sm text-slate-300 hover:bg-slate-700 hover:text-slate-100 focus:bg-slate-700 focus:text-slate-100 focus:outline-none',
                          activeIndex === index && ACTIVE_ITEM_CLASS,
                        )}
                        onMouseEnter={() => setKeyboardActiveIndex(index)}
                        onClick={() => handleAccountSelect(account.id)}
                      >
                        <ArrowRightLeft className="size-3.5 shrink-0 text-purple-400" />
                        <span className="min-w-0 flex-1 truncate">Transfer to {account.name}</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {transferAccounts.length > 0 && (
                <div
                  className="relative"
                  onMouseEnter={() => {
                    if (activeItem?.kind !== 'transfer') setKeyboardActiveIndex(menuItems.findIndex((item) => item.kind === 'transfer'))
                  }}
                >
                  <button
                    type="button"
                    id={itemId(menuItems.findIndex((item) => item.kind === 'transfer'))}
                    role="option"
                    aria-selected={activeItem?.kind === 'transfer' && !isInTransferFlyout}
                    tabIndex={-1}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-sm text-slate-300 hover:bg-slate-700 hover:text-slate-100 focus:bg-slate-700 focus:text-slate-100 focus:outline-none',
                      activeItem?.kind === 'transfer' && ACTIVE_ITEM_CLASS,
                    )}
                    aria-haspopup="listbox"
                    aria-expanded={showTransferFlyout}
                    onClick={() => {
                      setShowTransferFlyout(true)
                      inputRef.current?.focus()
                    }}
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5 text-purple-400" />
                    <span className="min-w-0 flex-1 truncate">Transfer to account</span>
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  </button>

                  {showTransferFlyout && (
                    <div
                      role="listbox"
                      aria-label="Transfer to account"
                      className={cn(
                        'absolute top-0 z-[1001] max-h-64 w-56 overflow-y-auto rounded-md border border-slate-600 bg-slate-900 p-1 shadow-xl',
                        flyoutSide === 'right' ? 'left-[calc(100%+0.5rem)]' : 'right-[calc(100%+0.5rem)]',
                      )}
                    >
                      {transferAccounts.map((account, index) => (
                        <button
                          key={account.id}
                          type="button"
                          id={transferItemId(index)}
                          role="option"
                          aria-selected={activeTransferIndex === index}
                          tabIndex={-1}
                          className={cn(
                            'w-full cursor-pointer rounded-sm px-2 py-1 text-left text-sm text-slate-300 hover:bg-slate-700 hover:text-slate-100 focus:bg-slate-700 focus:text-slate-100 focus:outline-none',
                            activeTransferIndex === index && ACTIVE_ITEM_CLASS,
                          )}
                          onMouseEnter={() => setActiveTransferIndex(index)}
                          onClick={() => handleAccountSelect(account.id)}
                        >
                          {account.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {isCurrentTransfer && transferMode === 'flexible' && (
                <div className="mt-1 border-t border-slate-700 pt-1">
                  <button
                    type="button"
                    id={itemId(menuItems.length - 1)}
                    role="option"
                    aria-selected={activeItem?.kind === 'not-transfer'}
                    tabIndex={-1}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-sm text-red-300 hover:bg-red-950 hover:text-red-200 focus:bg-red-950 focus:text-red-200 focus:outline-none',
                      activeItem?.kind === 'not-transfer' && 'bg-red-950 text-red-200',
                    )}
                    onMouseEnter={() => setKeyboardActiveIndex(menuItems.length - 1)}
                    onClick={handleNotTransfer}
                  >
                    <X className="h-3.5 w-3.5" />
                    Not a transfer
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
      </div>

      {error && <div className="text-xs text-red-400">{error}</div>}
    </div>
  )
}
