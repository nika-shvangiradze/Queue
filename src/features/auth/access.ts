export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

export type AccountAccess = {
  approvalStatus: ApprovalStatus;
  isAdmin: boolean;
  profileComplete: boolean;
  firstName: string;
  lastName: string;
  vehiclePlate: string;
  pendingApprovals: number | null;
};

export function destinationAfterLogin(access: Pick<AccountAccess, 'isAdmin' | 'approvalStatus'>): string {
  if (access.isAdmin) return '/admin';
  if (access.approvalStatus === 'approved') return '/queue';
  return '/account-status';
}

export function canViewQueue(access: Pick<AccountAccess, 'isAdmin' | 'approvalStatus'> | null): boolean {
  if (!access) return false;
  return access.isAdmin || access.approvalStatus === 'approved';
}

export function navLabels(isAdmin: boolean): string[] {
  if (isAdmin) return ['რიგი', 'კალენდარი', 'სტატისტიკა', 'პროფილი', 'ადმინისტრირება'];
  return ['რიგი', 'კალენდარი', 'სტატისტიკა', 'პროფილი'];
}

export function statusMessage(status: string): string {
  if (status === 'pending') {
    return 'თქვენი ანგარიში წარმატებით შეიქმნა. რიგში ჩასადგომად საჭიროა ადმინისტრატორის დასტური.';
  }
  if (status === 'rejected') {
    return 'თქვენი რეგისტრაცია უარყოფილია. რიგში ჩადგომა და დატენვა შეუძლებელია.';
  }
  if (status === 'suspended') {
    return 'თქვენი ანგარიში შეჩერებულია. ახალი დატენვა შეუძლებელია, სანამ ადმინისტრატორი ანგარიშს არ აღადგენს.';
  }
  return '';
}

export function isApprovalStatus(value: unknown): value is ApprovalStatus {
  return value === 'pending' || value === 'approved' || value === 'rejected' || value === 'suspended';
}
