import type { Account, Transaction } from '@/types'

export const TRANSFER_PAYEE_PATTERN = /^(Transfer|Payment|Draw|Deposit|Withdrawal): (.+)$/

export function parseGeneratedTransferPayee(
  payee: string | null | undefined,
): { prefix: string; accountName: string } | null {
  const match = payee?.trim().match(TRANSFER_PAYEE_PATTERN)
  if (!match) return null

  return {
    prefix: match[1],
    accountName: match[2],
  }
}

export function isGeneratedTransferPayee(payee: string | null | undefined): boolean {
  return parseGeneratedTransferPayee(payee) !== null
}

export function isTransfer(transaction: Transaction): boolean {
  return !!transaction.transfer_pair_id
}

export const STARTING_BALANCE_PAYEE = 'Starting Balance'

// Mirrors the Rust lock: Starting Balance keeps its payee, category, and account.
export function isStartingBalance(transaction: Pick<Transaction, 'payee' | 'transfer_pair_id'>): boolean {
  return !transaction.transfer_pair_id && transaction.payee === STARTING_BALANCE_PAYEE
}

export function normalizeTransferDirection(
  accountId: string,
  transferAccountId: string,
  amountMinor: number,
): { fromAccountId: string; toAccountId: string; amountMinor: number } {
  const isInflow = amountMinor > 0

  return {
    fromAccountId: isInflow ? transferAccountId : accountId,
    toAccountId: isInflow ? accountId : transferAccountId,
    amountMinor: Math.abs(amountMinor),
  }
}

export function getTransferTypeDisplay(transferType: string | null | undefined): string | null {
  if (!transferType) return null

  switch (transferType) {
    case 'regular_transfer':
      return 'Transfer'
    case 'loan_payment':
      return 'Loan Payment'
    case 'loan_draw':
      return 'Loan Draw'
    case 'loan_to_loan':
      return 'Loan Transfer'
    case 'tracking_deposit':
      return 'Tracking Deposit'
    case 'tracking_withdrawal':
      return 'Tracking Withdrawal'
    case 'tracking_to_tracking':
      return 'Tracking Transfer'
    default:
      return 'Transfer'
  }
}

export function getDisplayPayeeSync(transaction: Transaction, accounts: Account[]): string {
  if (!isTransfer(transaction)) {
    return transaction.payee
  }

  let transferAccountName: string | null = null

  if (transaction.transfer_account_id) {
    const transferAccount = accounts.find((account) => account.id === transaction.transfer_account_id)
    transferAccountName = transferAccount?.name || null
  }

  if (!transferAccountName) {
    if (transaction.transfer_account_name) {
      transferAccountName = transaction.transfer_account_name
    } else if (transaction.display_payee) {
      return transaction.display_payee
    } else {
      transferAccountName = parseGeneratedTransferPayee(transaction.payee)?.accountName ?? transaction.payee
    }
  }

  let prefix = 'Transfer'
  if (transaction.transfer_type === 'loan_payment') {
    prefix = 'Payment'
  } else if (transaction.transfer_type === 'loan_draw') {
    prefix = 'Draw'
  } else if (transaction.transfer_type === 'tracking_deposit') {
    prefix = 'Deposit'
  } else if (transaction.transfer_type === 'tracking_withdrawal') {
    prefix = 'Withdrawal'
  }

  return `${prefix}: ${transferAccountName}`
}

export function getTransferCategoryId(
  fromAccount: Account | undefined,
  toAccount: Account | undefined,
): string | undefined {
  if (!fromAccount || !toAccount) {
    return undefined
  }

  if (toAccount.account_type === 'loan' && toAccount.transfer_category_id) {
    return toAccount.transfer_category_id
  }
  if (fromAccount.account_type === 'loan' && fromAccount.transfer_category_id) {
    return fromAccount.transfer_category_id
  }
  if (toAccount.account_type === 'tracking' && toAccount.transfer_category_id) {
    return toAccount.transfer_category_id
  }
  if (fromAccount.account_type === 'tracking' && fromAccount.transfer_category_id) {
    return fromAccount.transfer_category_id
  }

  return undefined
}

export function logTransferType(
  fromAccount: Account | undefined,
  toAccount: Account | undefined,
  context: string,
  categoryId: string | undefined,
): void {
  if (!fromAccount || !toAccount) return

  if (toAccount.account_type === 'loan') {
    console.log(`${context}: ${fromAccount.account_type?.toUpperCase()} -> LOAN payment detected`, categoryId)
  } else if (fromAccount.account_type === 'loan') {
    console.log(`${context}: LOAN -> ${toAccount.account_type?.toUpperCase()} draw detected`, categoryId)
  } else if (toAccount.account_type === 'tracking') {
    console.log(`${context}: ${fromAccount.account_type?.toUpperCase()} -> TRACKING deposit detected`, categoryId)
  } else if (fromAccount.account_type === 'tracking') {
    console.log(`${context}: TRACKING -> ${toAccount.account_type?.toUpperCase()} withdrawal detected`, categoryId)
  } else {
    console.log(`${context}: Regular transfer detected`, categoryId)
  }
}
