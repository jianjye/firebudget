import { useQuery } from '@tanstack/react-query'
import * as api from '@/lib/desktopApi'

export const appUpdateKeys = {
  status: ['app', 'updates'] as const,
}

export function useAppUpdates() {
  const updateQuery = useQuery({
    queryKey: appUpdateKeys.status,
    queryFn: api.appCheckForUpdates,
    staleTime: 1000 * 60 * 60 * 6,
  })

  return {
    updateStatus: updateQuery.data,
    isCheckingForUpdates: updateQuery.isLoading,
    refetchUpdates: updateQuery.refetch,
  }
}
