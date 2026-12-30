import { createContext, useContext } from 'react'

export const MainScrollContext = createContext<HTMLElement | null>(null)

export function useMainScrollElement() {
  return useContext(MainScrollContext)
}
