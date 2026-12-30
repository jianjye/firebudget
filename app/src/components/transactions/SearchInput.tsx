import React, { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'

interface SearchInputProps {
  value: string
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void
  onClear: () => void
  placeholder?: string
  className?: string
}

export const SearchInput = React.memo<SearchInputProps>(({
  value,
  onChange,
  onClear,
  placeholder = 'Search transactions...',
  className = '',
}) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const [showClear, setShowClear] = useState(false)

  useEffect(() => {
    if (inputRef.current && inputRef.current.value !== value) {
      inputRef.current.value = value
      setShowClear(Boolean(value))
    }
  }, [value])

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setShowClear(Boolean(event.target.value))
    onChange(event)
  }

  const handleClear = () => {
    if (inputRef.current) {
      inputRef.current.value = ''
      setShowClear(false)
    }
    onClear()
  }

  return (
    <div className={`relative ${className || 'w-64'}`}>
      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-100" />
      <Input
        ref={inputRef}
        placeholder={placeholder}
        defaultValue={value}
        onChange={handleChange}
        className="w-full pl-8 pr-7 h-9 text-xs rounded-md transition-all"
      />
      {showClear && (
        <button
          type="button"
          onClick={handleClear}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 hover:text-slate-100 transition-colors"
          aria-label="Clear search"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  )
})

SearchInput.displayName = 'SearchInput'
