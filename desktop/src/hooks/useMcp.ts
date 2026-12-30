import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as api from '@/lib/desktopApi'

export const mcpKeys = { status: ['mcp', 'status'] as const, token: ['mcp', 'token'] as const }

export function useMcp() {
  const queryClient = useQueryClient()
  const statusQuery = useQuery({ queryKey: mcpKeys.status, queryFn: api.mcpStatus, refetchInterval: 15_000 })
  const setEnabled = useMutation({
    mutationFn: api.mcpSetEnabled,
    onSuccess: (status) => queryClient.setQueryData(mcpKeys.status, status),
  })
  const rotate = useMutation({
    mutationFn: api.mcpRotateToken,
    onSuccess: (token) => queryClient.setQueryData(mcpKeys.token, token),
  })
  return {
    status: statusQuery.data,
    isLoading: statusQuery.isLoading,
    error: statusQuery.error,
    setEnabled,
    rotate,
    getToken: () => queryClient.fetchQuery({ queryKey: mcpKeys.token, queryFn: api.mcpGetToken, staleTime: 0 }),
  }
}
