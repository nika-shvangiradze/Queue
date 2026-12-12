import { describe, expect, it } from 'vitest';
import { validateEmail, validatePassword, validatePlate } from './errors';

describe('registration validation', () => {
  it('requires a valid email, password length, and plate', () => {
    expect(validateEmail('driver@example.com')).toBeNull();
    expect(validateEmail('bad')).not.toBeNull();
    expect(validatePassword('1234567')).not.toBeNull();
    expect(validatePassword('12345678')).toBeNull();
    expect(validatePlate('aa-123-bb')).toBeNull();
    expect(validatePlate('12')).not.toBeNull();
  });
});
