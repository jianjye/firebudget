import { useCallback, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface MemoCellEditableProps {
  value: string
  onChange: (value: string) => void
  error?: string
  disabled?: boolean
  onEnterSave?: () => void
  onEscapeCancel?: () => void
}

export function MemoCellEditable({
  value,
  onChange,
  error,
  disabled = false,
  onEnterSave,
  onEscapeCancel,
}: MemoCellEditableProps) {
  const [inputValue, setInputValue] = useState(value)
  const inputRef = useRef<HTMLInputElement>(null)
  void inputRef

  const handleInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = event.target.value
    setInputValue(newValue)
    onChange(newValue)
  }, [onChange])

  const handleInputBlur = useCallback(() => {
    const trimmedValue = inputValue.trim()
    if (trimmedValue !== inputValue) {
      setInputValue(trimmedValue)
      onChange(trimmedValue)
    }
  }, [inputValue, onChange])

  const handleKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      onEnterSave?.()
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onEscapeCancel?.()
    }
  }, [onEnterSave, onEscapeCancel])

  return (
    <div className="w-full min-w-0 space-y-1">
      <Input
        ref={inputRef}
        {...TEXT_ASSIST_OFF}
        type="text"
        value={inputValue}
        onChange={handleInputChange}
        onBlur={handleInputBlur}
        onKeyDown={handleKeyDown}
        placeholder="Add memo (optional)"
        className={`text-sm h-8 w-full px-1.5 focus-visible:ring-offset-0 ${
          error ? 'border-red-500 bg-red-950 text-red-400' : ''
        }`}
        disabled={disabled}
        maxLength={500}
      />
      {error && <div className="text-xs text-red-400">{error}</div>}
    </div>
  )
}
