import type { ReactNode } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  /** Disable the Escape key / outside click close. Useful when a form is mid-flight. */
  dismissOnEscape?: boolean
}

export function Modal({
  open,
  onClose,
  title,
  children,
  dismissOnEscape = true,
}: ModalProps) {
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-md border bg-slate-800 p-6 text-slate-100 sm:rounded-xl"
        onEscapeKeyDown={(event) => {
          if (!dismissOnEscape) event.preventDefault()
        }}
        onPointerDownOutside={(event) => {
          if (!dismissOnEscape) event.preventDefault()
        }}
        onInteractOutside={(event) => {
          if (!dismissOnEscape) event.preventDefault()
        }}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="text-lg font-semibold text-slate-100">
            {title}
          </DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}
