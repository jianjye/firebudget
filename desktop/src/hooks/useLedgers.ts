import { useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import * as api from '@/lib/desktopApi'
import { useAppStore } from '@/stores/appStore'
import type { Ledger, LedgerSetupMethod, LedgerStats } from '@/types'

export const ledgerKeys = {
  all: ['ledgers'] as const,
  stats: ['ledgers', 'stats'] as const,
  detail: (id: string) => ['ledgers', id] as const,
}

function upsertLedger(ledgers: Ledger[] | undefined, ledger: Ledger): Ledger[] {
  if (!ledgers) return [ledger]

  const existingIndex = ledgers.findIndex((item) => item.id === ledger.id)
  if (existingIndex === -1) return [ledger, ...ledgers]

  return ledgers.map((item, index) => index === existingIndex ? ledger : item)
}

export function useLedgers() {
  const queryClient = useQueryClient()
  const activeLedgerId = useAppStore((s) => s.activeLedgerId)
  const setActiveLedger = useAppStore((s) => s.setActiveLedger)
  const clearActiveLedger = useAppStore((s) => s.clearActiveLedger)
  const forgetLedgerUsage = useAppStore((s) => s.forgetLedgerUsage)

  const { data: ledgers = [], isLoading, error } = useQuery({
    queryKey: ledgerKeys.all,
    queryFn: () => api.ledgerList(),
  })

  const createLedger = useMutation({
    mutationFn: (input: {
      name: string
      description?: string
      currency?: string
      date_format?: Ledger['date_format']
      number_format?: Ledger['number_format']
      setup_method: LedgerSetupMethod
    }) =>
      api.ledgerCreate(
        {
          name: input.name,
          description: input.description,
          currency: input.currency,
          date_format: input.date_format,
          number_format: input.number_format,
        },
        input.setup_method,
      ),
    onSuccess: (ledger) => {
      queryClient.setQueryData<Ledger[]>(ledgerKeys.all, (ledgers) => upsertLedger(ledgers, ledger))
      queryClient.setQueryData(ledgerKeys.detail(ledger.id), ledger)
      queryClient.invalidateQueries({ queryKey: ledgerKeys.all })
      queryClient.invalidateQueries({ queryKey: ledgerKeys.stats })
      setActiveLedger(ledger.id)
    },
  })

  const createSampleLedger = useMutation({
    mutationFn: (input: {
      name: string
      description?: string
      currency?: string
      date_format?: Ledger['date_format']
      number_format?: Ledger['number_format']
    }) =>
      api.ledgerCreateSample(input),
    onSuccess: (ledger) => {
      queryClient.setQueryData<Ledger[]>(ledgerKeys.all, (ledgers) => upsertLedger(ledgers, ledger))
      queryClient.setQueryData(ledgerKeys.detail(ledger.id), ledger)
      queryClient.invalidateQueries({ queryKey: ledgerKeys.all })
      queryClient.invalidateQueries({ queryKey: ledgerKeys.stats })
      setActiveLedger(ledger.id)
    },
  })

  const updateLedger = useMutation({
    mutationFn: ({ id, ...input }: { id: string } & Partial<Pick<Ledger, 'name' | 'description' | 'currency' | 'date_format' | 'number_format'>>) =>
      api.ledgerUpdatePreferences(id, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ledgerKeys.all })
    },
  })

  const deleteLedger = useMutation({
    mutationFn: (id: string) => api.ledgerDelete(id),
    onSuccess: (_result, id) => {
      forgetLedgerUsage(id)
      queryClient.removeQueries({ queryKey: ledgerKeys.detail(id) })
      queryClient.invalidateQueries({ queryKey: ledgerKeys.all })
      queryClient.invalidateQueries({ queryKey: ledgerKeys.stats })
      if (activeLedgerId === id) {
        clearActiveLedger()
      }
    },
  })

  return {
    ledgers,
    isLoading,
    error,
    createLedger: createLedger.mutateAsync,
    updateLedger: updateLedger.mutateAsync,
    createSampleLedger: createSampleLedger.mutateAsync,
    deleteLedger: deleteLedger.mutateAsync,
    createLedgerAsync: createLedger.mutateAsync,
    updateLedgerAsync: updateLedger.mutateAsync,
    createSampleLedgerAsync: createSampleLedger.mutateAsync,
    deleteLedgerAsync: deleteLedger.mutateAsync,
    isCreating: createLedger.isPending,
    isCreatingSample: createSampleLedger.isPending,
    isUpdating: updateLedger.isPending,
    isDeleting: deleteLedger.isPending,
  }
}

export function useLedgerStats() {
  const { data: stats = [], isLoading, error } = useQuery({
    queryKey: ledgerKeys.stats,
    queryFn: () => api.ledgerStatsList(),
    // Counts change with every account, transaction and category edit, none of
    // which invalidate this key. It's one cheap call, so refetch on each visit
    // to the budget list instead of showing counts from before those edits.
    staleTime: 0,
  })
  const statsByLedgerId = useMemo(
    () => new Map(stats.map((item: LedgerStats) => [item.ledger_id, item])),
    [stats],
  )

  return {
    stats,
    statsByLedgerId,
    isLoading,
    error,
  }
}

export function useLedger(ledgerId: string | undefined) {
  const { data: ledger, isLoading, error } = useQuery({
    queryKey: ledgerKeys.detail(ledgerId || ''),
    queryFn: () => api.ledgerGet(ledgerId!),
    enabled: !!ledgerId,
  })

  return {
    ledger,
    isLoading,
    error,
  }
}
