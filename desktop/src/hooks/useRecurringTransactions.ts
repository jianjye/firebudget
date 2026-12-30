import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import * as api from '@/lib/desktopApi'
import type {
  CreateRecurringRuleInput,
  RecurrencePreviewInput,
  RecurringMaterializationResult,
  UpdateRecurringRuleInput,
} from '@/types'
import { useLedgerContext } from './useLedgerContext'

export const recurringKeys = {
  all: (ledgerId: string) => ['recurringTransactions', ledgerId] as const,
  projectedRoot: (ledgerId: string) =>
    ['recurringTransactions', ledgerId, 'projected'] as const,
  projected: (ledgerId: string, accountId?: string) =>
    [...recurringKeys.projectedRoot(ledgerId), accountId ?? 'all'] as const,
  preview: (input: RecurrencePreviewInput) =>
    [
      'recurringTransactions',
      'preview',
      input.start_date,
      input.interval_count,
      input.interval_unit,
      input.count ?? 3,
      input.end_date ?? null,
    ] as const,
  sweepStatus: (ledgerId: string) =>
    ['recurringTransactions', ledgerId, 'sweepStatus'] as const,
}

export interface RecurringSweepStatus {
  result: RecurringMaterializationResult | null
  error: string | null
}

function mutationErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

export function useRecurringTransactions(accountId?: string) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: recurringKeys.projected(ledgerId, accountId),
    queryFn: () => api.recurringTransactionList(ledgerId, accountId),
    staleTime: 30_000,
  })
}

export function useRecurrencePreview(input: RecurrencePreviewInput | null) {
  const fallback: RecurrencePreviewInput = {
    start_date: '',
    interval_count: 1,
    interval_unit: 'month',
    count: 3,
  }
  const value = input ?? fallback

  return useQuery({
    queryKey: recurringKeys.preview(value),
    queryFn: () => api.recurringTransactionPreview(value),
    enabled: Boolean(input?.start_date && input.interval_count > 0),
    staleTime: Number.POSITIVE_INFINITY,
    // Keep the last dates on screen while the next interval is calculated.
    placeholderData: keepPreviousData,
  })
}

export function useRecurringSweepStatus() {
  const ledgerId = useLedgerContext()
  return useQuery<RecurringSweepStatus>({
    queryKey: recurringKeys.sweepStatus(ledgerId),
    queryFn: async () => ({ result: null, error: null }),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export function useRecurringMutations() {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: recurringKeys.projectedRoot(ledgerId) }),
      queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] }),
      queryClient.invalidateQueries({ queryKey: ['loanInterest'] }),
      queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] }),
      queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] }),
      queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] }),
    ])
  }

  const recordSweepResult = (result: RecurringMaterializationResult) => {
    queryClient.setQueryData<RecurringSweepStatus>(
      recurringKeys.sweepStatus(ledgerId),
      { result, error: null },
    )
  }

  const createMutation = useMutation({
    mutationFn: (input: CreateRecurringRuleInput) =>
      api.recurringTransactionCreate(ledgerId, input),
    onSuccess: async (result) => {
      recordSweepResult(result.materialization)
      await invalidate()
      toast.success('Recurring transaction saved.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to save recurring transaction.'),
    ),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateRecurringRuleInput }) =>
      api.recurringTransactionUpdate(ledgerId, id, input),
    onSuccess: async (result) => {
      recordSweepResult(result.materialization)
      await invalidate()
      toast.success('Recurring transaction updated.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to update recurring transaction.'),
    ),
  })

  const stopMutation = useMutation({
    mutationFn: ({ id, expectedRevision }: { id: string; expectedRevision: number }) =>
      api.recurringTransactionStop(ledgerId, id, expectedRevision),
    onSuccess: async () => {
      await invalidate()
      toast.success('Recurring transaction stopped.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to stop recurring transaction.'),
    ),
  })

  const enterMutation = useMutation({
    mutationFn: (id: string) => api.recurringTransactionEnterNext(ledgerId, id),
    onSuccess: async (result) => {
      recordSweepResult(result)
      await invalidate()
      toast.success('Transaction entered and recurring schedule advanced.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to enter recurring transaction.'),
    ),
  })

  const sweepMutation = useMutation({
    mutationFn: () => api.recurringTransactionMaterializeDue(ledgerId),
    onSuccess: async (result) => {
      recordSweepResult(result)
      await invalidate()
    },
    onError: (error) => {
      queryClient.setQueryData<RecurringSweepStatus>(
        recurringKeys.sweepStatus(ledgerId),
        {
          result: null,
          error: error instanceof Error
            ? error.message
            : 'Some recurring transactions could not be generated.',
        },
      )
      toast.error(mutationErrorMessage(
        error,
        'Some recurring transactions could not be generated.',
      ))
    },
  })

  return {
    createRecurring: createMutation.mutateAsync,
    updateRecurring: updateMutation.mutateAsync,
    stopRecurring: stopMutation.mutateAsync,
    enterRecurring: enterMutation.mutateAsync,
    materializeDue: sweepMutation.mutateAsync,
    createMutation,
    updateMutation,
    stopMutation,
    enterMutation,
    sweepMutation,
  }
}
