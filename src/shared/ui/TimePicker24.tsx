import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  HOURS_24,
  MINUTES_60,
  formatClock,
  moveHourGrid,
  moveMinuteList,
  normalizeClock,
  padClockPart,
  parseClock,
} from '../../features/reservations/lib/timePicker';

type TimePicker24Props = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  nextDayHint?: string | null;
};

export function TimePicker24({ id, label, value, onChange, disabled = false, nextDayHint = null }: TimePicker24Props) {
  const parsed = parseClock(normalizeClock(value || '00:00'));
  const [open, setOpen] = useState(false);
  const [hourFocus, setHourFocus] = useState(parsed.hour);
  const [minuteFocus, setMinuteFocus] = useState(parsed.minute);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hourRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const minuteRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listId = useId();
  const display = formatClock(parsed.hour, parsed.minute);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      hourRefs.current[hourFocus]?.focus();
      minuteRefs.current[minuteFocus]?.scrollIntoView({ block: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, hourFocus, minuteFocus]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent | TouchEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('touchstart', onPointer);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('touchstart', onPointer);
    };
  }, [open]);

  function commit(hour: number, minute: number) {
    onChange(formatClock(hour, minute));
  }

  function closeAndFocus() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onTriggerKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setHourFocus(parsed.hour);
      setMinuteFocus(parsed.minute);
      setOpen(true);
    }
  }

  function onHourKey(event: KeyboardEvent<HTMLButtonElement>, hour: number) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
      return;
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      return;
    }
    const next = moveHourGrid(hour, event.key);
    if (next !== hour || ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      setHourFocus(next);
      hourRefs.current[next]?.focus();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      commit(hour, parsed.minute);
      minuteRefs.current[parsed.minute]?.focus();
    }
  }

  function onMinuteKey(event: KeyboardEvent<HTMLButtonElement>, minute: number) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
      return;
    }
    const next = moveMinuteList(minute, event.key);
    if (next !== minute || ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(event.key)) {
      event.preventDefault();
      setMinuteFocus(next);
      minuteRefs.current[next]?.focus();
      minuteRefs.current[next]?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      commit(parsed.hour, minute);
      closeAndFocus();
    }
  }

  return (
    <div className="field time-picker" ref={rootRef}>
      <span id={`${id}-label`}>{label}</span>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="time-picker-trigger"
        aria-labelledby={`${id}-label ${id}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={disabled}
        onClick={() => {
          setOpen((current) => {
            if (!current) {
              setHourFocus(parsed.hour);
              setMinuteFocus(parsed.minute);
            }
            return !current;
          });
        }}
        onKeyDown={onTriggerKey}
      >
        <span className="time-picker-value">{display}</span>
        <span className="time-picker-format" aria-hidden="true">
          24სთ
        </span>
      </button>
      <input type="hidden" name={id} value={display} />
      {nextDayHint ? (
        <p className="time-picker-nextday" role="status">
          {nextDayHint}
        </p>
      ) : null}
      {open ? (
        <div className="time-picker-panel" id={listId} role="dialog" aria-label={`${label}, 24-საათიანი ფორმატი`}>
          <div className="time-picker-columns">
            <div>
              <p className="time-picker-heading" id={`${id}-hours`}>
                საათი
              </p>
              <div className="time-picker-hours" role="listbox" aria-labelledby={`${id}-hours`} aria-activedescendant={`${id}-hour-${padClockPart(hourFocus)}`}>
                {HOURS_24.map((hour) => (
                  <button
                    key={hour}
                    id={`${id}-hour-${padClockPart(hour)}`}
                    ref={(node) => {
                      hourRefs.current[hour] = node;
                    }}
                    type="button"
                    role="option"
                    aria-selected={hour === parsed.hour}
                    tabIndex={hour === hourFocus ? 0 : -1}
                    className={`time-picker-option${hour === parsed.hour ? ' is-selected' : ''}`}
                    onClick={() => {
                      commit(hour, parsed.minute);
                      setHourFocus(hour);
                    }}
                    onKeyDown={(event) => onHourKey(event, hour)}
                  >
                    {padClockPart(hour)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="time-picker-heading" id={`${id}-minutes`}>
                წუთი
              </p>
              <div className="time-picker-minutes" role="listbox" aria-labelledby={`${id}-minutes`}>
                {MINUTES_60.map((minute) => (
                  <button
                    key={minute}
                    id={`${id}-minute-${padClockPart(minute)}`}
                    ref={(node) => {
                      minuteRefs.current[minute] = node;
                    }}
                    type="button"
                    role="option"
                    aria-selected={minute === parsed.minute}
                    tabIndex={minute === minuteFocus ? 0 : -1}
                    className={`time-picker-option${minute === parsed.minute ? ' is-selected' : ''}`}
                    onClick={() => {
                      commit(parsed.hour, minute);
                      setMinuteFocus(minute);
                      setOpen(false);
                    }}
                    onKeyDown={(event) => onMinuteKey(event, minute)}
                  >
                    {padClockPart(minute)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p className="time-picker-preview" aria-live="polite">
            {display}
          </p>
        </div>
      ) : null}
    </div>
  );
}
