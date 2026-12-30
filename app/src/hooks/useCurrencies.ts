import { useQuery } from '@tanstack/react-query'

import * as api from '@/lib/desktopApi'

export const currencyKeys = {
  all: ['currencies'] as const,
}

export function useCurrencies() {
  const { data: currencies = [], isLoading, error } = useQuery({
    queryKey: currencyKeys.all,
    queryFn: () => api.currencyList(),
    staleTime: Infinity,
  })

  return {
    currencies,
    isLoading,
    error,
  }
}
