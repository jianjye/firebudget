import React from 'react'
import { AlertTriangle, RefreshCw, XCircle, Info } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface ErrorMessageProps {
  error: string | Error
  variant?: 'error' | 'warning' | 'info'
  className?: string
  onRetry?: () => void
  retryText?: string
}

export const ErrorMessage: React.FC<ErrorMessageProps> = ({
  error,
  variant = 'error',
  className,
  onRetry,
  retryText = 'Try Again'
}) => {
  const errorMessage = error instanceof Error ? error.message : error

  const icons = {
    error: XCircle,
    warning: AlertTriangle,
    info: Info
  }

  const colors = {
    error: 'border-red-900 bg-red-950 text-red-400',
    warning: 'border-amber-900 bg-amber-950 text-amber-400',
    info: 'border-sky-900 bg-sky-950 text-sky-400'
  }

  const Icon = icons[variant]

  return (
    <Alert className={cn(colors[variant], className)}>
      <Icon className="h-4 w-4" />
      <AlertDescription className="flex items-center justify-between">
        <span>{errorMessage}</span>
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="ml-4 border-current text-current hover:bg-current/10"
          >
            <RefreshCw className="w-3 h-3" />
            {retryText}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

interface FormErrorProps {
  error?: string
  className?: string
}

export const FormError: React.FC<FormErrorProps> = ({ error, className }) => {
  if (!error) return null

  return (
    <div className={cn('flex items-center gap-2 text-sm text-red-400 mt-1', className)}>
      <XCircle className="w-3 h-3 flex-shrink-0" />
      <span>{error}</span>
    </div>
  )
}

interface InlineErrorProps {
  message: string
  className?: string
}

export const InlineError: React.FC<InlineErrorProps> = ({ message, className }) => (
  <div className={cn('flex items-center gap-1 text-xs text-red-400', className)}>
    <XCircle className="w-3 h-3" />
    <span>{message}</span>
  </div>
)

interface EmptyStateProps {
  icon?: React.ReactNode
  title: string
  description?: string
  action?: {
    label: string
    onClick: () => void
  }
  className?: string
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className
}) => (
  <div className={cn(
    'flex flex-col items-center justify-center p-8 text-center',
    className
  )}>
    {icon && (
      <div className="w-12 h-12 rounded-full bg-slate-800 flex items-center justify-center mb-4">
        {icon}
      </div>
    )}
    <h3 className="text-lg font-medium text-slate-100 mb-2">{title}</h3>
    {description && (
      <p className="text-slate-400 text-sm mb-4 max-w-md">{description}</p>
    )}
    {action && (
      <Button onClick={action.onClick} className="bg-purple-700 hover:bg-purple-800">
        {action.label}
      </Button>
    )}
  </div>
)

interface NetworkErrorProps {
  onRetry: () => void
  className?: string
}

export const NetworkError: React.FC<NetworkErrorProps> = ({ onRetry, className }) => (
  <ErrorMessage
    error="Unable to connect to the server. Please check your internet connection."
    variant="error"
    onRetry={onRetry}
    retryText="Reconnect"
    className={className}
  />
)

interface ValidationErrorsProps {
  errors: string[]
  className?: string
}

export const ValidationErrors: React.FC<ValidationErrorsProps> = ({
  errors,
  className
}) => {
  if (!errors.length) return null

  return (
    <Alert className={cn('border-red-900 bg-red-950', className)}>
      <AlertTriangle className="h-4 w-4 text-red-400" />
      <AlertDescription>
        <div className="text-red-400">
          <div className="font-medium mb-1">Please fix the following errors:</div>
          <ul className="list-disc list-inside space-y-1 text-sm">
            {errors.map((error, index) => (
              <li key={index}>{error}</li>
            ))}
          </ul>
        </div>
      </AlertDescription>
    </Alert>
  )
}