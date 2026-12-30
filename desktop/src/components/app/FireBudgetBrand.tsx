import { cn } from '@/lib/utils'
import { FireBudgetLogo, type FireBudgetLogoSize } from './FireBudgetLogo'

interface FireBudgetBrandProps {
  className?: string
  logoClassName?: string
  logoSize?: FireBudgetLogoSize
  textClassName?: string
}

export function FireBudgetBrand({
  className,
  logoClassName,
  logoSize = 'md',
  textClassName,
}: FireBudgetBrandProps) {
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <FireBudgetLogo size={logoSize} className={logoClassName} />
      <span className={cn('text-logo text-2xl font-semibold tracking-tight', textClassName)}>
        FireBudget
      </span>
    </div>
  )
}
