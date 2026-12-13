import { useEffect, useId, useRef, useState } from 'react';
import { fetchQueueContact } from '../api/contactApi';
import { messageFromError } from '../lib/errors';
import { isMobileCallingDevice, telHref } from '../lib/phone';

type CallButtonProps = {
  entryId: string;
  driverName: string;
  hasPhone: boolean;
  hidden?: boolean;
  tone?: 'light' | 'dark';
};

function PhoneIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1.1-.3 1.2.4 2.5.6 3.8.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C11.4 21 3 12.6 3 3c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.6.6 3.8.1.4 0 .8-.3 1.1L6.6 10.8z"
      />
    </svg>
  );
}

export function CallButton({ entryId, driverName, hasPhone, hidden = false, tone = 'light' }: CallButtonProps) {
  const menuId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [phone, setPhone] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (hidden) return null;

  async function loadPhone(): Promise<string | null> {
    const contact = await fetchQueueContact(entryId);
    if (!contact.hasPhone || !contact.phoneE164) {
      setNotice('ტელეფონის ნომერი არ არის დამატებული');
      return null;
    }
    setPhone(contact.phoneE164);
    return contact.phoneE164;
  }

  async function handleClick() {
    setNotice(null);
    if (!hasPhone) {
      setNotice('ტელეფონის ნომერი არ არის დამატებული');
      return;
    }
    setPending(true);
    try {
      const nextPhone = phone ?? (await loadPhone());
      if (!nextPhone) return;
      if (isMobileCallingDevice()) {
        window.location.href = telHref(nextPhone);
        return;
      }
      setOpen((current) => !current);
    } catch (caught) {
      setNotice(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  async function copyNumber() {
    setPending(true);
    try {
      const nextPhone = phone ?? (await loadPhone());
      if (!nextPhone) return;
      await navigator.clipboard.writeText(nextPhone);
      setNotice('ნომერი დაკოპირდა');
      setOpen(false);
    } catch (caught) {
      setNotice(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  async function callNumber() {
    setPending(true);
    try {
      const nextPhone = phone ?? (await loadPhone());
      if (!nextPhone) return;
      window.location.href = telHref(nextPhone);
    } catch (caught) {
      setNotice(messageFromError(caught));
    } finally {
      setPending(false);
    }
  }

  const missing = !hasPhone;
  const label = missing ? 'ტელეფონის ნომერი არ არის დამატებული' : `დარეკვა: ${driverName}`;

  return (
    <span className={`call-control call-control-${tone}`} ref={rootRef}>
      <button
        type="button"
        className={`call-button${missing ? ' is-missing' : ''}`}
        aria-label={label}
        title={missing ? 'ტელეფონის ნომერი არ არის დამატებული' : 'დარეკვა'}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={missing || pending}
        onClick={() => void handleClick()}
      >
        <PhoneIcon />
      </button>
      {open && phone ? (
        <span className="call-menu" id={menuId} role="menu">
          <button type="button" role="menuitem" onClick={() => void callNumber()}>
            დარეკვა
          </button>
          <button type="button" role="menuitem" onClick={() => void copyNumber()}>
            ნომრის კოპირება
          </button>
        </span>
      ) : null}
      {notice ? (
        <span className="call-notice" role="status">
          {notice}
        </span>
      ) : null}
    </span>
  );
}
