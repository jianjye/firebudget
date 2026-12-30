import { type ReactNode, useState } from 'react'
import { Sidebar } from './Sidebar'
import { MainScrollContext } from './MainScrollContext'

interface LayoutProps {
  children: ReactNode
}

export function Layout({ children }: LayoutProps) {
  const [mainElement, setMainElement] = useState<HTMLElement | null>(null)

  return (
    <div className="min-h-screen surface-gradient-warm">
      <div className="flex flex-col h-screen">
        <div className="flex flex-1 overflow-hidden">
          <Sidebar />
          <MainScrollContext.Provider value={mainElement}>
            <main ref={setMainElement} className="flex-1 overflow-y-auto surface-glow-teal">
              <div className="min-h-full px-6 pb-6 pt-2">{children}</div>
            </main>
          </MainScrollContext.Provider>
        </div>
      </div>
    </div>
  )
}
