import { useEffect, useId, useRef, useState } from 'react';

type MonthOption = {
  year: number;
  month: number;
  label: string;
};

export function MonthPicker({
  id,
  label,
  year,
  month,
  options,
  onChange,
}: {
  id: string;
  label: string;
  year: number;
  month: number;
  options: MonthOption[];
  onChange: (year: number, month: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.year === year && option.month === month),
  );
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const selected = options[selectedIndex];

  useEffect(() => {
    if (!open) return;
    listRef.current?.focus();
    const selectedOption = listRef.current?.querySelector('[aria-selected="true"]');
    selectedOption?.scrollIntoView({ block: 'nearest' });

    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    onChange(option.year, option.month);
    setOpen(false);
  }

  function move(delta: number) {
    setActiveIndex((current) => Math.min(options.length - 1, Math.max(0, current + delta)));
  }

  return (
    <div className="field month-picker" ref={rootRef}>
      <span id={`${id}-label`}>{label}</span>
      <button
        id={id}
        type="button"
        className="month-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={`${id}-label ${id}`}
        onClick={() => {
          setActiveIndex(selectedIndex);
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setActiveIndex(selectedIndex);
            setOpen(true);
          }
        }}
      >
        <span>{selected?.label ?? ''}</span>
        <span className="month-picker-chevron" aria-hidden="true" />
      </button>
      {open ? (
        <ul
          id={listId}
          ref={listRef}
          className="month-picker-list"
          role="listbox"
          tabIndex={-1}
          aria-labelledby={`${id}-label`}
          aria-activedescendant={`${id}-option-${activeIndex}`}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setOpen(false);
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              move(1);
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              move(-1);
            }
            if (event.key === 'Home') {
              event.preventDefault();
              setActiveIndex(0);
            }
            if (event.key === 'End') {
              event.preventDefault();
              setActiveIndex(options.length - 1);
            }
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              choose(activeIndex);
            }
          }}
        >
          {options.map((option, index) => {
            const isSelected = option.year === year && option.month === month;
            return (
              <li
                key={`${option.year}-${option.month}`}
                id={`${id}-option-${index}`}
                role="option"
                aria-selected={isSelected}
                className={`month-picker-option${isSelected ? ' is-selected' : ''}${index === activeIndex ? ' is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(index)}
              >
                <span>{option.label}</span>
                {isSelected ? <span className="month-picker-check" aria-hidden="true">✓</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
