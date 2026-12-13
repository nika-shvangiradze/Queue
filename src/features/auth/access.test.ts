import { describe, expect, it } from 'vitest';
import { canViewQueue, destinationAfterLogin, navLabels, statusMessage } from './access';

describe('unified authentication routing', () => {
  it('sends administrators to the administration dashboard', () => {
    expect(destinationAfterLogin({ isAdmin: true, approvalStatus: 'approved' })).toBe('/admin');
  });

  it('sends approved regular users to the charging queue', () => {
    expect(destinationAfterLogin({ isAdmin: false, approvalStatus: 'approved' })).toBe('/queue');
  });

  it('sends pending, rejected, and suspended users to the account status page', () => {
    expect(destinationAfterLogin({ isAdmin: false, approvalStatus: 'pending' })).toBe('/account-status');
    expect(destinationAfterLogin({ isAdmin: false, approvalStatus: 'rejected' })).toBe('/account-status');
    expect(destinationAfterLogin({ isAdmin: false, approvalStatus: 'suspended' })).toBe('/account-status');
  });
});

describe('queue visibility', () => {
  it('allows approved drivers and administrators to view the queue', () => {
    expect(canViewQueue({ isAdmin: false, approvalStatus: 'approved' })).toBe(true);
    expect(canViewQueue({ isAdmin: true, approvalStatus: 'approved' })).toBe(true);
  });

  it('hides the queue from unauthenticated, pending, rejected, and suspended accounts', () => {
    expect(canViewQueue(null)).toBe(false);
    expect(canViewQueue({ isAdmin: false, approvalStatus: 'pending' })).toBe(false);
    expect(canViewQueue({ isAdmin: false, approvalStatus: 'rejected' })).toBe(false);
    expect(canViewQueue({ isAdmin: false, approvalStatus: 'suspended' })).toBe(false);
  });
});

describe('navigation labels', () => {
  it('shows driver sections for regular users', () => {
    expect(navLabels(false)).toEqual(['რიგი', 'კალენდარი', 'სტატისტიკა', 'პროფილი']);
  });

  it('adds administration only for administrators', () => {
    expect(navLabels(true)).toEqual(['რიგი', 'კალენდარი', 'სტატისტიკა', 'პროფილი', 'ადმინისტრირება']);
  });
});

describe('account status messages', () => {
  it('explains pending approval in Georgian', () => {
    expect(statusMessage('pending')).toBe(
      'თქვენი ანგარიში წარმატებით შეიქმნა. რიგში ჩასადგომად საჭიროა ადმინისტრატორის დასტური.',
    );
  });

  it('explains rejected and suspended accounts in Georgian', () => {
    expect(statusMessage('rejected')).toContain('უარყოფილია');
    expect(statusMessage('suspended')).toContain('შეჩერებულია');
  });
});
