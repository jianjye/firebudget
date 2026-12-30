import { TransactionList } from '@/components/transactions/TransactionList'

interface TransactionsScreenProps {
  /** When null, the screen shows all accounts; otherwise scoped to one. */
  accountId: string | null
}

export function TransactionsScreen({ accountId }: TransactionsScreenProps) {
  return <TransactionList accountId={accountId} />
}
