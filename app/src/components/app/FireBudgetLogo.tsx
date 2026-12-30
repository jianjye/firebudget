import { cn } from '@/lib/utils'

const sizeClasses = {
  sm: {
    frame: 'h-10 w-10 shadow-lg shadow-purple-500/25',
    icon: 'size-[22px]',
  },
  md: {
    frame: 'h-12 w-12 shadow-lg shadow-purple-500/25',
    icon: 'size-[26px]',
  },
  lg: {
    frame: 'h-14 w-14 shadow-xl shadow-purple-500/25',
    icon: 'size-[31px]',
  },
}

export type FireBudgetLogoSize = keyof typeof sizeClasses

interface FireBudgetLogoProps {
  size?: FireBudgetLogoSize
  className?: string
}

export function FireBudgetLogo({ size = 'md', className }: FireBudgetLogoProps) {
  const classes = sizeClasses[size]

  return (
    <div
      className={cn(
        'flex flex-shrink-0 items-center justify-center rounded-[40%] bg-gradient-to-br from-[#6b22aa] via-[#6b26d9] to-[#db2979]',
        classes.frame,
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn('text-white', classes.icon)}
        aria-hidden="true"
      >
        <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
      </svg>
    </div>
  )
}
