import { describe, expect, it } from 'vitest';
import { normalizeGeorgianPhone, telHref, validateGeorgianPhone } from './phone';

describe('Georgian phone normalization', () => {
  it('accepts national numbers and numbers with the country code', () => {
    expect(normalizeGeorgianPhone('555123456')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('555 12 34 56')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('0555123456')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('+995555123456')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('+995 555 12 34 56')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('995555123456')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('00995555123456')).toBe('+995555123456');
    expect(normalizeGeorgianPhone('(555) 12-34-56')).toBe('+995555123456');
  });

  it('rejects invalid numbers', () => {
    expect(normalizeGeorgianPhone('')).toBeNull();
    expect(normalizeGeorgianPhone('12345')).toBeNull();
    expect(normalizeGeorgianPhone('455123456')).toBeNull();
    expect(normalizeGeorgianPhone('+995322123456')).toBeNull();
    expect(normalizeGeorgianPhone('+15551234567')).toBeNull();
    expect(normalizeGeorgianPhone('5551234567')).toBeNull();
    expect(validateGeorgianPhone('abc')).toBe('შეიყვანეთ სწორი ქართული მობილურის ნომერი.');
    expect(validateGeorgianPhone('')).toBe('შეიყვანეთ ტელეფონის ნომერი.');
  });

  it('builds a tel link from the normalized number', () => {
    expect(telHref('+995555123456')).toBe('tel:+995555123456');
  });
});
