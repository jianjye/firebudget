import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import * as api from '@/lib/desktopApi'
import { useLedgerContext } from './useLedgerContext'
import type {
  AddLoanInterestRateInput,
  CreateLoanStatementAdjustmentInput,
  CreateLoanInterestSettingsInput,
  LoanInterestConfigurationPreview,
  LoanInterestDetails,
  LoanInterestMaterializationResult,
  LoanInterestRecalculationPreview,
  UpdateLoanInterestSettingsInput,
} from '@/types'

export const loanInterestKeys = {
  all: (accountId: string) => ['loanInterest', accountId] as const,
  details: (accountId: string) => [...loanInterestKeys.all(accountId), 'details'] as const,
  projection: (accountId: string, year: number, month: number) =>
    [...loanInterestKeys.all(accountId), 'projection', year, month] as const,
  posting: (accountId: string, postingId: string) =>
    [...loanInterestKeys.all(accountId), 'posting', postingId] as const,
  recalculationPreview: (accountId: string) =>
    [...loanInterestKeys.all(accountId), 'recalculationPreview'] as const,
  sweepStatus: (ledgerId: string) => ['loanInterestSweepStatus', ledgerId] as const,
}

export interface LoanInterestSweepStatus {
  result: LoanInterestMaterializationResult | null
  error: string | null
}

function mutationErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

/**
 * Settings, rate history, and generated postings for a single loan. A missing
 * account id deliberately disables the query so loan dialogs can mount before
 * the account selection is complete.
 */
export function useLoanInterest(accountId?: string) {
  return useQuery<LoanInterestDetails>({
    queryKey: loanInterestKeys.details(accountId ?? 'none'),
    queryFn: () => api.loanInterestGet(accountId as string),
    enabled: Boolean(accountId),
    staleTime: 30_000,
  })
}

export function useLoanInterestProjection(
  accountId: string | undefined,
  year: number | undefined,
  month: number | undefined,
) {
  return useQuery({
    queryKey: loanInterestKeys.projection(accountId ?? 'none', year ?? 0, month ?? 0),
    queryFn: () => api.loanInterestProjection(accountId as string, year as number, month as number),
    enabled: Boolean(accountId && year && month),
    staleTime: 30_000,
  })
}

export function useLoanInterestPosting(
  accountId: string | undefined,
  postingId: string | undefined,
) {
  return useQuery({
    queryKey: loanInterestKeys.posting(accountId ?? 'none', postingId ?? 'none'),
    queryFn: () => api.loanInterestPosting(postingId as string),
    enabled: Boolean(accountId && postingId),
    staleTime: 30_000,
  })
}

/** Non-mutating stale-calculation check for the persistent account indicator. */
export function useLoanInterestRecalculationPreview(accountId?: string, enabled = true) {
  return useQuery<LoanInterestRecalculationPreview>({
    queryKey: loanInterestKeys.recalculationPreview(accountId ?? 'none'),
    queryFn: () => api.loanInterestRecalculationPreview(accountId as string),
    enabled: Boolean(accountId && enabled),
    staleTime: 30_000,
  })
}

export function useLoanInterestSweepStatus() {
  const ledgerId = useLedgerContext()
  return useQuery<LoanInterestSweepStatus>({
    queryKey: loanInterestKeys.sweepStatus(ledgerId),
    queryFn: async () => ({ result: null, error: null }),
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export function useLoanInterestMutations() {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  const invalidateAccount = async (accountId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: loanInterestKeys.all(accountId) }),
      queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] }),
      queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] }),
      queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] }),
    ])
  }

  const configureMutation = useMutation({
    mutationFn: (input: CreateLoanInterestSettingsInput) =>
      api.loanInterestConfigure(ledgerId, input),
    onSuccess: async (_result, input) => {
      await invalidateAccount(input.account_id)
      toast.success('Loan interest automation enabled.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to configure loan interest.'),
    ),
  })

  const configurationPreviewMutation = useMutation<LoanInterestConfigurationPreview, unknown, CreateLoanInterestSettingsInput>({
    mutationFn: (input) => api.loanInterestConfigurationPreview(ledgerId, input),
  })

  const updateSettingsMutation = useMutation({
    mutationFn: ({ accountId, input }: {
      accountId: string
      input: UpdateLoanInterestSettingsInput
    }) => api.loanInterestUpdateSettings(accountId, input),
    onSuccess: async (_result, variables) => {
      await invalidateAccount(variables.accountId)
      toast.success('Loan interest settings updated.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to update loan interest settings.'),
    ),
  })

  const addRateMutation = useMutation({
    mutationFn: (input: AddLoanInterestRateInput) =>
      api.loanInterestAddRate(input),
    onSuccess: async (_result, input) => {
      await invalidateAccount(input.account_id)
      toast.success('Interest-rate change saved.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to save the interest-rate change.'),
    ),
  })

  const ratePreviewMutation = useMutation({
    mutationFn: (input: AddLoanInterestRateInput) =>
      api.loanInterestAddRatePreview(input),
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to preview the interest-rate change.'),
    ),
  })

  const recalculationPreviewMutation = useMutation({
    mutationFn: ({ accountId, asOf }: { accountId: string; asOf?: string }) =>
      api.loanInterestRecalculationPreview(accountId, asOf),
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to preview the loan-interest recalculation.'),
    ),
  })

  const recalculateMutation = useMutation({
    mutationFn: ({ accountId, asOf }: { accountId: string; asOf?: string }) =>
      api.loanInterestRecalculateApply(accountId, asOf),
    onSuccess: async (_result, variables) => {
      await invalidateAccount(variables.accountId)
      toast.success('Loan interest refreshed.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to refresh loan interest.'),
    ),
  })

  const matchStatementMutation = useMutation({
    mutationFn: (input: CreateLoanStatementAdjustmentInput) =>
      api.loanInterestMatchStatement(input),
    onSuccess: async (_result, input) => {
      await invalidateAccount(input.account_id)
      toast.success('Loan statement balance matched.')
    },
    onError: (error) => toast.error(
      mutationErrorMessage(error, 'Failed to match the loan statement balance.'),
    ),
  })

  const materializeMutation = useMutation({
    mutationFn: () => api.loanInterestMaterializeDue(ledgerId),
    onSuccess: async (result) => {
      queryClient.setQueryData<LoanInterestSweepStatus>(
        loanInterestKeys.sweepStatus(ledgerId),
        { result, error: null },
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['loanInterest'] }),
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] }),
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] }),
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] }),
      ])
    },
    onError: (error) => {
      queryClient.setQueryData<LoanInterestSweepStatus>(
        loanInterestKeys.sweepStatus(ledgerId),
        {
          result: null,
          error: mutationErrorMessage(error, 'Some loan interest could not be generated.'),
        },
      )
      toast.error(mutationErrorMessage(
        error,
        'Some loan interest could not be generated.',
      ))
    },
  })

  return {
    configureLoanInterest: configureMutation.mutateAsync,
    previewLoanInterestConfiguration: configurationPreviewMutation.mutateAsync,
    updateLoanInterestSettings: updateSettingsMutation.mutateAsync,
    addLoanInterestRate: addRateMutation.mutateAsync,
    previewLoanInterestRateChange: ratePreviewMutation.mutateAsync,
    previewLoanInterestRecalculation: recalculationPreviewMutation.mutateAsync,
    recalculateLoanInterest: recalculateMutation.mutateAsync,
    // Retain semantic aliases for callers that describe recalculation as a
    // refresh, while keeping the native command names explicit above.
    refreshLoanInterest: recalculateMutation.mutateAsync,
    matchLoanStatement: matchStatementMutation.mutateAsync,
    materializeLoanInterestDue: materializeMutation.mutateAsync,
    configureMutation,
    configurationPreviewMutation,
    updateSettingsMutation,
    addRateMutation,
    ratePreviewMutation,
    recalculationPreviewMutation,
    recalculateMutation,
    matchStatementMutation,
    materializeMutation,
  }
}
