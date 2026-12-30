import { useState, useCallback, useRef, useMemo, memo } from 'react'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Check, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { CurrencyMetadata } from '@/types'

export const DATE_FORMAT_OPTIONS = [
  { value: 'MDY', label: 'MM/DD/YYYY', example: '01/28/2026' },
  { value: 'DMY', label: 'DD/MM/YYYY', example: '28/01/2026' },
  { value: 'YMD', label: 'YYYY-MM-DD', example: '2026-01-28' },
]

export const NUMBER_FORMAT_OPTIONS = [
  { value: 'comma_dot', label: '10,000.00' },
  { value: 'dot_comma', label: '10.000,00' },
  { value: 'space_comma', label: '10 000,00' },
]

export const CurrencyCombobox = memo(function CurrencyCombobox({
  value,
  onChange,
  currencies,
}: {
  value: string
  onChange: (value: string) => void
  currencies: CurrencyMetadata[]
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [triggerWidth, setTriggerWidth] = useState<number | undefined>()

  const selectedCurrency = currencies.find((currency) => currency.code === value)

  const filteredCurrencies = useMemo(() => {
    if (!search) return currencies
    const lower = search.toLowerCase()
    return currencies.filter(
      (currency) =>
        currency.code.toLowerCase().includes(lower) ||
        currency.name.toLowerCase().includes(lower),
    )
  }, [currencies, search])

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen && triggerRef.current) {
      setTriggerWidth(triggerRef.current.offsetWidth)
    }
    if (!nextOpen) {
      setSearch('')
    }
    setOpen(nextOpen)
  }, [])

  return (
    <Popover open={open} onOpenChange={handleOpenChange} modal>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between"
        >
          {selectedCurrency
            ? `${selectedCurrency.code} - ${selectedCurrency.name}`
            : value
              ? `${value} - loading...`
              : 'Select currency...'}
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="p-0 z-[100]"
        style={triggerWidth ? { width: triggerWidth } : undefined}
      >
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search currency..."
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandEmpty>No currency found.</CommandEmpty>
            <CommandGroup>
              {filteredCurrencies.map((currency) => (
                <CommandItem
                  key={currency.code}
                  value={currency.code}
                  onSelect={() => {
                    onChange(currency.code)
                    handleOpenChange(false)
                  }}
                >
                  <Check
                    className={cn(
                      'mr-2 h-4 w-4',
                      value === currency.code ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                  {currency.code} - {currency.name} ({currency.symbol})
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
})
