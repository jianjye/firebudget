import React from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

interface LoadingSpinnerProps {
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

export const LoadingSpinner: React.FC<LoadingSpinnerProps> = ({ 
  size = 'md', 
  className 
}) => {
  const sizeClasses = {
    sm: 'w-4 h-4',
    md: 'w-6 h-6',
    lg: 'w-8 h-8'
  }

  return (
    <Loader2
      className={cn(
        'animate-spin text-purple-400',
        sizeClasses[size],
        className
      )}
    />
  )
}

interface LoadingOverlayProps {
  isLoading: boolean
  children: React.ReactNode
  className?: string
}

export const LoadingOverlay: React.FC<LoadingOverlayProps> = ({
  isLoading,
  children,
  className
}) => {
  return (
    <div className={cn('relative', className)}>
      {children}
      {isLoading && (
        <div className="absolute inset-0 bg-slate-950 backdrop-blur-sm flex items-center justify-center rounded-md">
          <div className="bg-slate-800 px-4 py-3 rounded-lg border flex items-center gap-3">
            <LoadingSpinner size="sm" />
            <span className="text-sm text-slate-300">Loading...</span>
          </div>
        </div>
      )}
    </div>
  )
}

interface SkeletonProps {
  className?: string
  variant?: 'text' | 'rectangular' | 'circular'
}

export const Skeleton: React.FC<SkeletonProps> = ({ 
  className, 
  variant = 'rectangular' 
}) => {
  const baseClasses = 'animate-pulse bg-slate-900'
  
  const variantClasses = {
    text: 'h-4 rounded',
    rectangular: 'rounded-md',
    circular: 'rounded-full'
  }

  return (
    <div 
      className={cn(
        baseClasses, 
        variantClasses[variant], 
        className
      )} 
    />
  )
}

// Pre-built skeleton components for common UI elements
export const TableRowSkeleton: React.FC = () => (
  <tr className="border-b border-slate-800">
    <td className="p-3">
      <Skeleton className="h-4 w-24" variant="text" />
    </td>
    <td className="p-3">
      <Skeleton className="h-4 w-16" variant="text" />
    </td>
    <td className="p-3">
      <Skeleton className="h-4 w-20" variant="text" />
    </td>
    <td className="p-3">
      <Skeleton className="h-4 w-12" variant="text" />
    </td>
  </tr>
)

export const CardSkeleton: React.FC = () => (
  <div className="bg-slate-800 border rounded-lg p-6 space-y-4">
    <Skeleton className="h-6 w-32" variant="text" />
    <Skeleton className="h-4 w-full" variant="text" />
    <Skeleton className="h-4 w-3/4" variant="text" />
    <div className="flex justify-between pt-2">
      <Skeleton className="h-8 w-20" variant="rectangular" />
      <Skeleton className="h-8 w-16" variant="rectangular" />
    </div>
  </div>
)

interface LoadingButtonProps {
  isLoading: boolean
  children: React.ReactNode
  className?: string
  disabled?: boolean
  onClick?: () => void
}

export const LoadingButton: React.FC<LoadingButtonProps> = ({
  isLoading,
  children,
  className,
  disabled,
  onClick
}) => {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md',
        'bg-purple-600 hover:bg-purple-700 disabled:bg-slate-900',
        'text-white text-sm font-medium',
        'transition-colors duration-200',
        'disabled:cursor-not-allowed disabled:text-slate-400',
        className
      )}
      disabled={disabled || isLoading}
      onClick={onClick}
    >
      {isLoading && <LoadingSpinner size="sm" />}
      {children}
    </button>
  )
}