import { useState, useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PlusCircle, Download, ArrowLeft } from 'lucide-react'
import { formatCurrency } from '@/lib/formatters'
import type { NumberFormat } from '@/types'
import {
  CurrencyCombobox,
  DATE_FORMAT_OPTIONS,
  NUMBER_FORMAT_OPTIONS,
} from './LedgerFormFields'
import { useCurrencies } from '@/hooks/useCurrencies'
import { useLedgers } from '@/hooks/useLedgers'

interface NewLedgerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type Step = 'name' | 'setup-method'

export function NewLedgerDialog({ open, onOpenChange }: NewLedgerDialogProps) {
  const navigate = useNavigate()
  const { createLedger, isCreating } = useLedgers()
  const { currencies } = useCurrencies()

  const [step, setStep] = useState<Step>('name')
  const [ledgerName, setLedgerName] = useState('')
  const [dateFormat, setDateFormat] = useState('MDY')
  const [numberFormat, setNumberFormat] = useState('comma_dot')
  const [currency, setCurrency] = useState('USD')

  useEffect(() => {
    if (!open) {
      setStep('name')
      setLedgerName('')
      setDateFormat('MDY')
      setNumberFormat('comma_dot')
      setCurrency('USD')
    }
  }, [open])

  const create = async (setupMethod: 'template' | 'ynab') => {
    const ledger = await createLedger({
      name: ledgerName.trim(),
      date_format: dateFormat as 'MDY' | 'DMY' | 'YMD',
      number_format: numberFormat as NumberFormat,
      currency,
      setup_method: setupMethod,
    })

    onOpenChange(false)
    navigate({ to: setupMethod === 'template' ? '/budget' : '/import/ynab' })
    return ledger
  }

  const selectedCurrency = currencies.find((item) => item.code === currency)
  const previewMinorUnit = selectedCurrency?.minor_unit ?? 2

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {step === 'name' ? (
          <>
            <DialogHeader>
              <DialogTitle>Start a New Budget</DialogTitle>
              <DialogDescription>
                Set up your new budget with a name and format settings.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label htmlFor="new-ledger-name">Budget Name</Label>
                <Input
                  id="new-ledger-name"
                  placeholder="e.g., My Budget, Household Budget"
                  value={ledgerName}
                  onChange={(e) => setLedgerName(e.target.value)}
                  autoComplete="off"
                  autoFocus
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="new-ledger-currency">Currency</Label>
                <CurrencyCombobox value={currency} onChange={setCurrency} currencies={currencies} />
              </div>

              <div className="grid gap-2">
                <div>
                  <Label htmlFor="new-ledger-date-format">Date Input Format</Label>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Used when typing dates and importing CSV files
                  </p>
                </div>
                <Select value={dateFormat} onValueChange={setDateFormat}>
                  <SelectTrigger id="new-ledger-date-format">
                    <SelectValue placeholder="Select date format" />
                  </SelectTrigger>
                  <SelectContent>
                    {DATE_FORMAT_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                        <span className="ml-2 text-slate-400">{option.example}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="new-ledger-number-format">Number Format</Label>
                <Select value={numberFormat} onValueChange={setNumberFormat}>
                  <SelectTrigger id="new-ledger-number-format" className="font-mono">
                    <SelectValue placeholder="Select number format" />
                  </SelectTrigger>
                  <SelectContent>
                    {NUMBER_FORMAT_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value} className="font-mono">
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="bg-slate-900 rounded-lg p-4">
                <p className="text-xs text-slate-500 uppercase tracking-wider mb-2">
                  Preview
                </p>
                <p className="text-lg font-mono text-slate-100">
                  {formatCurrency(1234.56, currency, numberFormat as NumberFormat, previewMinorUnit)}
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => setStep('setup-method')}
                disabled={!ledgerName.trim()}
                className="bg-purple-700 text-white hover:bg-purple-800"
              >
                Continue
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>How would you like to start?</DialogTitle>
              <DialogDescription>
                Choose how to set up "{ledgerName}"
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-4">
              <button
                type="button"
                onClick={() => void create('template')}
                disabled={isCreating}
                className="flex items-center gap-4 rounded-lg border border-slate-600 bg-slate-900 p-4 text-left transition-colors hover:border-purple-500 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-lg border border-slate-600 bg-slate-800">
                  <PlusCircle className="h-6 w-6 text-slate-200" />
                </div>
                <div>
                  <div className="font-medium text-slate-100">Start with a template</div>
                  <div className="text-sm text-slate-400">
                    Start with common categories you can rename or delete.
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => void create('ynab')}
                disabled={isCreating}
                className="flex items-center gap-4 rounded-lg border border-slate-600 bg-slate-900 p-4 text-left transition-colors hover:border-purple-500 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-lg border border-slate-600 bg-slate-800">
                  <Download className="h-6 w-6 text-slate-200" />
                </div>
                <div>
                  <div className="font-medium text-slate-100">Import from YNAB</div>
                  <div className="text-sm text-slate-400">
                    Create this budget from your YNAB export. FireBudget won't add starter categories.
                  </div>
                </div>
              </button>
            </div>

            <DialogFooter className="sm:justify-start sm:space-x-0">
              <Button variant="outline" onClick={() => setStep('name')} disabled={isCreating}>
                <ArrowLeft className="w-4 h-4" />
                Back
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
