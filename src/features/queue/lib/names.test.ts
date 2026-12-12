import { describe, expect, it } from 'vitest';
import { validateName } from './names';
import { messageFromError } from './errors';
import { containsPrivateIdentifier, parseQueueSnapshot } from '../model/types';

describe('name validation', () => {
  it('accepts Georgian names', () => {
    expect(validateName('მარიამ')).toBeNull();
    expect(validateName('ჯაფარიძე')).toBeNull();
  });

  it('rejects empty and numeric names', () => {
    expect(validateName(' ')).not.toBeNull();
    expect(validateName('ნიკა2')).not.toBeNull();
  });
});

describe('errors and public payloads', () => {
  it('maps server codes to Georgian messages', () => {
    expect(messageFromError({ message: 'NOT_YOUR_TURN' })).toContain('პირველ');
    expect(messageFromError({ message: 'CHARGER_BUSY' })).toContain('დაკავებულია');
  });

  it('parses a public snapshot and rejects private identifiers', () => {
    const snapshot = parseQueueSnapshot({
      serverNow: '2026-12-12T14:10:00.000Z',
      chargerState: 'waiting',
      active: null,
      waiting: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          position: 1,
          displayName: 'მარიამ ჯაფარიძე',
          firstName: 'მარიამ',
          lastName: 'ჯაფარიძე',
          joinedAt: '2026-12-12T14:00:00.000Z',
        },
      ],
      me: null,
    });
    expect(snapshot.waiting[0]?.displayName).toBe('მარიამ ჯაფარიძე');
    expect(containsPrivateIdentifier(snapshot)).toBe(false);
    expect(containsPrivateIdentifier({ user_id: 'secret' })).toBe(true);
  });
});
