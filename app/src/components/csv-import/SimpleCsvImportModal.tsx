import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { apiClient } from '@/lib/api'
import { sortAccountsByName } from '@/lib/utils'
import { formatDate } from '@/lib/formatters'
import { useLedgerContext } from '@/hooks/useLedgerContext'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { formatCurrency } from '@/lib/formatters'
import { transactionKeys } from '@/hooks/useTransactions'
import { accountKeys } from '@/hooks/useAccounts'
import { toast } from 'sonner'

interface SimpleCsvImportModalProps {
  isOpen: boolean
  onClose: () => void
  accountId?: string
  accountName?: string
  filePath: string
  fileName: string
  accounts?: Array<{ id: string; name: string; account_type: string; is_closed?: boolean }>
}

interface ParsedTransaction {
  date: string
  payee: string
  memo: string
  amount: number
}

export function SimpleCsvImportModal({
  isOpen,
  onClose,
  accountId,
  accountName,
  filePath,
  fileName,
  accounts,
}: SimpleCsvImportModalProps) {
  const queryClient = useQueryClient()
  const ledgerId = useLedgerContext()
  const { currency, dateFormat, numberFormat, minorUnit } = useLedgerFormat()
  const [visibleTransactions, setVisibleTransactions] = useState<ParsedTransaction[]>([])
  const [totalRowsInCsv, setTotalRowsInCsv] = useState(0)
  const [earliestTransactionDate, setEarliestTransactionDate] = useState<string | null>(null)
  const [correctionWarnings, setCorrectionWarnings] = useState<string[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isImporting, setIsImporting] = useState(false)
  const [selectedAccountId, setSelectedAccountId] = useState<string>(accountId || '')
  const [error, setError] = useState<{ message: string; type: string } | null>(null)

  const availableAccounts = sortAccountsByName(accounts?.filter((account) => !account.is_closed) || [])
  const selectedAccount = availableAccounts.find((account) => account.id === selectedAccountId)
    || (accountId && accountName
      ? { id: accountId, name: accountName, account_type: '', is_closed: false }
      : null)

  useEffect(() => {
    if (!isOpen) return

    let cancelled = false

    const previewFile = async () => {
      setIsLoading(true)
      setError(null)

      try {
        const result = await apiClient.previewCsvImport(ledgerId, filePath, dateFormat)
        if (cancelled) return

        setVisibleTransactions(result.transactions)
        setEarliestTransactionDate(result.earliest_transaction_date)
        setTotalRowsInCsv(result.total_rows_processed || result.total_count || result.transactions.length)
        setCorrectionWarnings(result.warnings || [])
      } catch (previewError: any) {
        if (cancelled) return

        setError({
          message: previewError?.message || 'Failed to preview CSV file',
          type: 'validation',
        })
      } finally {
        if (!cancelled) {
          setIsLoading(false)
        }
      }
    }

    previewFile()

    return () => {
      cancelled = true
    }
  }, [dateFormat, filePath, isOpen, ledgerId])

  const formatAccountType = (accountType: string) => {
    switch (accountType) {
      case 'cash':
        return 'Cash'
      case 'credit':
        return 'Credit Card'
      case 'loan':
        return 'Loan'
      case 'tracking':
        return 'Tracking'
      default:
        return accountType ? accountType.charAt(0).toUpperCase() + accountType.slice(1) : ''
    }
  }

  const showImportSuccessMessage = (result: {
    imported_count: number
    skipped_count: number
    corrected_count?: number
    correction_summary?: string[]
  }) => {
    const mainMessage = `${result.imported_count.toLocaleString()} transactions imported successfully`
    const details: string[] = []

    if (result.corrected_count && result.corrected_count > 0) {
      if (result.correction_summary && result.correction_summary.length > 0) {
        details.push(`Corrections: ${result.correction_summary.join(', ')}`)
      } else {
        details.push(`${result.corrected_count} correction${result.corrected_count === 1 ? '' : 's'}`)
      }
    }

    if (result.skipped_count > 0) {
      details.push(`${result.skipped_count} skipped`)
    }

    toast.success('Import Complete', {
      description: details.length > 0 ? `${mainMessage} • ${details.join(' • ')}` : mainMessage,
    })
  }

  const handleImport = async () => {
    if (!selectedAccountId) return

    setIsImporting(true)
    setError(null)

    try {
      const result = await apiClient.importTransactionsFromCsv(
        ledgerId,
        filePath,
        selectedAccountId,
        dateFormat,
      )

      showImportSuccessMessage(result)
      onClose()

      await queryClient.invalidateQueries({ queryKey: transactionKeys.all(ledgerId) })
      await queryClient.invalidateQueries({ queryKey: accountKeys.all(ledgerId) })
      if (result.affected_months.length > 0) {
        await Promise.all(result.affected_months.map((month) =>
          queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId, 'month', month.year, month.month] })
        ))
        await queryClient.invalidateQueries({
          predicate: (query) =>
            Array.isArray(query.queryKey)
            && query.queryKey[0] === 'budgets'
            && query.queryKey[1] === ledgerId
            && query.queryKey[2] === 'multiMonth',
        })
      } else {
        await queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
      }
    } catch (importError: any) {
      setError({
        message: importError?.message || 'Import failed',
        type: 'server',
      })
    } finally {
      setIsImporting(false)
    }
  }

  const getErrorClasses = (errorType: string) => {
    if (errorType === 'validation') {
      return {
        card: 'border-amber-800 bg-amber-950',
        icon: 'text-amber-400',
      }
    }

    return {
      card: 'border-red-800 bg-red-950',
      icon: 'text-red-400',
    }
  }

  if (isLoading) {
    return (
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="sm:max-w-md md:max-w-lg lg:max-w-2xl bg-slate-800 border">
          <DialogHeader>
            <DialogTitle className="text-xl text-slate-100">Import from CSV</DialogTitle>
            <DialogDescription>Please wait while the CSV file is being processed...</DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-center py-12">
            <div className="text-slate-400">Processing CSV file...</div>
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-md md:max-w-2xl lg:max-w-4xl max-h-[90vh] bg-slate-800 border flex flex-col">
        <DialogHeader className="flex-shrink-0">
          <DialogTitle className="text-xl text-slate-100">Import from CSV</DialogTitle>
          <DialogDescription className="sr-only">
            Review the CSV import summary, select the destination account, and confirm the import.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto min-h-0 pr-4 -mr-4">
          <div className="space-y-6">
            <div className="space-y-1">
              <div className="text-left text-slate-400">
                <span className="font-medium text-slate-100">{totalRowsInCsv.toLocaleString()}</span> transactions will be imported from{' '}
                <span className="font-medium text-purple-400">{fileName}</span> into
              </div>

              <div>
                <Select
                  value={selectedAccountId}
                  onValueChange={setSelectedAccountId}
                  disabled={availableAccounts.length <= 1}
                >
                  <SelectTrigger className="w-full bg-slate-900 border-slate-700 text-slate-100">
                    <SelectValue>
                      {selectedAccount?.name || 'Select an account...'}
                    </SelectValue>
                  </SelectTrigger>
                  {availableAccounts.length > 1 && (
                    <SelectContent className="bg-slate-900 border-slate-700">
                      {availableAccounts.map((account) => (
                        <SelectItem key={account.id} value={account.id}>
                          <div className="flex items-center justify-between w-full">
                            <span>{account.name}</span>
                            <span className="text-slate-400 text-sm ml-2">
                              {formatAccountType(account.account_type)}
                            </span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  )}
                </Select>
              </div>
            </div>

            {error && (
              <Card className={getErrorClasses(error.type).card}>
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className={`w-5 h-5 mt-0.5 flex-shrink-0 ${getErrorClasses(error.type).icon}`} />
                    <div>
                      <p className="text-sm font-medium text-slate-100 mb-1">{error.message}</p>
                      <p className="text-xs opacity-80">
                        {error.type === 'validation'
                          ? 'Ensure the CSV has recognizable date, payee, and amount columns.'
                          : 'Please try again.'}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {earliestTransactionDate && (
              <Card className="border-amber-800 bg-amber-950">
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-amber-400 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm text-amber-100">
                        This file contains {totalRowsInCsv.toLocaleString()} transaction{totalRowsInCsv === 1 ? '' : 's'} dating back to{' '}
                        {formatDate(earliestTransactionDate, dateFormat)}.
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {correctionWarnings.length > 0 && (
              <Card className="border-amber-800 bg-amber-950">
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-amber-400 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="text-sm font-medium text-amber-100 mb-2">Data Quality Corrections</p>
                      {correctionWarnings.map((warning, index) => (
                        <p key={index} className="text-sm text-amber-100">
                          {warning}
                        </p>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            <div className="space-y-2">
              <h3 className="text-slate-100 font-medium">Preview</h3>
              <div className="rounded-md border overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow className="border-slate-700 hover:bg-transparent bg-slate-900 text-xs">
                      <TableHead className="text-slate-300 py-2 px-3 w-28">DATE</TableHead>
                      <TableHead className="text-slate-300 py-2 px-3">PAYEE</TableHead>
                      <TableHead className="text-slate-300 py-2 px-3">MEMO</TableHead>
                      <TableHead className="text-slate-300 py-2 px-3 text-right">AMOUNT</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleTransactions.slice(0, 5).map((transaction, index) => (
                      <TableRow key={`${transaction.date}-${transaction.payee}-${index}`} className="border-slate-700">
                        <TableCell className="py-1.5 px-3 text-slate-400 text-xs font-mono">
                          {transaction.date}
                        </TableCell>
                        <TableCell className="py-1.5 px-3 text-slate-100 text-sm font-medium">
                          {transaction.payee}
                        </TableCell>
                        <TableCell className="py-1.5 px-3 text-slate-400 text-sm">
                          {transaction.memo || '—'}
                        </TableCell>
                        <TableCell className="py-1.5 px-3 text-right">
                          <span className={`font-mono text-sm font-medium tabular-nums ${transaction.amount > 0 ? 'text-emerald-400' : 'text-slate-200'}`}>
                            {transaction.amount > 0 ? '+' : transaction.amount < 0 ? '-' : ''}
                            {formatCurrency(Math.abs(transaction.amount), currency, numberFormat, minorUnit)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                    {visibleTransactions.length > 5 && (
                      <TableRow className="border-slate-700">
                        <TableCell colSpan={4} className="py-3 text-center text-slate-400 text-sm">
                          ... and {(totalRowsInCsv - 5).toLocaleString()} more transaction{totalRowsInCsv - 5 === 1 ? '' : 's'} to be imported
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter className="flex-shrink-0 pt-4">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={handleImport}
            disabled={isImporting || visibleTransactions.length === 0 || !selectedAccountId}
          >
            {isImporting ? 'Importing...' : 'Import Transactions'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
