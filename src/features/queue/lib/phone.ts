const INVALID_PHONE = 'შეიყვანეთ სწორი ქართული მობილურის ნომერი.';

export function normalizeGeorgianPhone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 32 || [...trimmed].some((char) => char.charCodeAt(0) < 32)) {
    return null;
  }

  let digits = trimmed.replace(/[^0-9+]/g, '');
  if (digits.startsWith('+')) {
    digits = digits.slice(1);
  }
  if (!/^[0-9]+$/.test(digits)) {
    return null;
  }
  if (/^009955[0-9]{8}$/.test(digits)) {
    digits = digits.slice(2);
  }
  if (/^9955[0-9]{8}$/.test(digits)) {
    return `+${digits}`;
  }
  if (/^05[0-9]{8}$/.test(digits)) {
    return `+995${digits.slice(1)}`;
  }
  if (/^5[0-9]{8}$/.test(digits)) {
    return `+995${digits}`;
  }
  return null;
}

export function validateGeorgianPhone(value: string): string | null {
  if (!value.trim()) {
    return 'შეიყვანეთ ტელეფონის ნომერი.';
  }
  return normalizeGeorgianPhone(value) ? null : INVALID_PHONE;
}

export function isMobileCallingDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const narrow = window.matchMedia('(max-width: 820px)').matches;
  return mobileUa || (coarse && narrow);
}

export function telHref(phoneE164: string): string {
  return `tel:${phoneE164}`;
}
