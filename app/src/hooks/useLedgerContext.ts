/**
 * Desktop ledger context — reads active ledger from app store instead of URL params.
 */

import { useAppStore } from '@/stores/appStore'

export function useLedgerContext(): string {
  const ledgerId = useAppStore((s) => s.activeLedgerId)
  if (!ledgerId) {
    throw new Error('No active ledger. Select or create a ledger first.')
  }
  return ledgerId
}
