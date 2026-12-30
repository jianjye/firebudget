import * as React from "react"

import { cn } from "@/lib/utils"
import { TEXT_ASSIST_OFF } from "@/lib/textAssist"

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        {...TEXT_ASSIST_OFF}
        type={type}
        className={cn(
          "flex h-10 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-base ring-offset-slate-950 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-slate-100 placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-purple-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }