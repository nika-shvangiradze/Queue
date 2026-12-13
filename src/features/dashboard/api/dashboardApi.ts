import { supabase } from '../../../shared/lib/supabase';

export type DashboardChartPoint = {
  date: string;
  sessions: number;
  durationSeconds: number;
};

export type DashboardQueue = {
  status: 'waiting' | 'charging';
  position: number | null;
  chargingStartedAt: string | null;
  plannedDepartureAt: string | null;
  elapsedSeconds: number | null;
};

export type PersonalDashboard = {
  firstName: string;
  lastName: string;
  email: string;
  vehiclePlate: string;
  year: number;
  month: number;
  queue: DashboardQueue | null;
  ongoing: DashboardQueue | null;
  completedSessions: number;
  durationSeconds: number;
  averageDurationSeconds: number;
  lifetimeCompletedSessions: number;
  lifetimeDurationSeconds: number;
  chart: DashboardChartPoint[];
  detailAvailable: boolean;
};

export type HistoryItem = {
  id: string;
  chargingDate: string;
  chargingStartedAt: string;
  plannedDepartureAt: string | null;
  chargingEndedAt: string;
  durationSeconds: number;
  completionStatus: string;
};

export type ChargingHistory = {
  year: number;
  month: number;
  page: number;
  pageSize: number;
  total: number;
  items: HistoryItem[];
};

export type DriverProfile = {
  firstName: string;
  lastName: string;
  email: string;
  emailConfirmed: boolean;
  vehiclePlate: string;
  phoneE164: string | null;
  deletionRequestedAt: string | null;
  approvalStatus: string;
  profileComplete: boolean;
  isAdmin: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseQueue(value: unknown): DashboardQueue | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  const status = value.status === 'waiting' || value.status === 'charging' ? value.status : null;
  if (!status) return null;
  return {
    status,
    position: value.position === null ? null : asNumber(value.position),
    chargingStartedAt: asString(value.chargingStartedAt),
    plannedDepartureAt: asString(value.plannedDepartureAt),
    elapsedSeconds: value.elapsedSeconds === null ? null : asNumber(value.elapsedSeconds),
  };
}

export function parseDashboard(value: unknown): PersonalDashboard {
  if (!isRecord(value) || !Array.isArray(value.chart)) throw new Error('SNAPSHOT_INVALID');
  const chart = value.chart.map((item) => {
    if (!isRecord(item)) throw new Error('SNAPSHOT_INVALID');
    return {
      date: asString(item.date) ?? '',
      sessions: asNumber(item.sessions) ?? 0,
      durationSeconds: asNumber(item.durationSeconds) ?? 0,
    };
  });
  return {
    firstName: asString(value.firstName) ?? '',
    lastName: asString(value.lastName) ?? '',
    email: asString(value.email) ?? '',
    vehiclePlate: asString(value.vehiclePlate) ?? '',
    year: asNumber(value.year) ?? 0,
    month: asNumber(value.month) ?? 0,
    queue: parseQueue(value.queue),
    ongoing: parseQueue(value.ongoing),
    completedSessions: asNumber(value.completedSessions) ?? 0,
    durationSeconds: asNumber(value.durationSeconds) ?? 0,
    averageDurationSeconds: asNumber(value.averageDurationSeconds) ?? 0,
    lifetimeCompletedSessions: asNumber(value.lifetimeCompletedSessions) ?? 0,
    lifetimeDurationSeconds: asNumber(value.lifetimeDurationSeconds) ?? 0,
    chart,
    detailAvailable: value.detailAvailable === true,
  };
}

export function parseHistory(value: unknown): ChargingHistory {
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('SNAPSHOT_INVALID');
  const items = value.items.map((item) => {
    if (!isRecord(item)) throw new Error('SNAPSHOT_INVALID');
    const id = asString(item.id);
    const chargingStartedAt = asString(item.chargingStartedAt);
    const chargingEndedAt = asString(item.chargingEndedAt);
    if (!id || !chargingStartedAt || !chargingEndedAt) throw new Error('SNAPSHOT_INVALID');
    return {
      id,
      chargingDate: asString(item.chargingDate) ?? '',
      chargingStartedAt,
      plannedDepartureAt: asString(item.plannedDepartureAt),
      chargingEndedAt,
      durationSeconds: asNumber(item.durationSeconds) ?? 0,
      completionStatus: asString(item.completionStatus) ?? 'completed',
    };
  });
  return {
    year: asNumber(value.year) ?? 0,
    month: asNumber(value.month) ?? 0,
    page: asNumber(value.page) ?? 1,
    pageSize: asNumber(value.pageSize) ?? 10,
    total: asNumber(value.total) ?? 0,
    items,
  };
}

export function parseProfile(value: unknown): DriverProfile {
  if (!isRecord(value)) throw new Error('SNAPSHOT_INVALID');
  return {
    firstName: asString(value.firstName) ?? '',
    lastName: asString(value.lastName) ?? '',
    email: asString(value.email) ?? '',
    emailConfirmed: value.emailConfirmed === true,
    vehiclePlate: asString(value.vehiclePlate) ?? '',
    phoneE164: asString(value.phoneE164),
    deletionRequestedAt: asString(value.deletionRequestedAt),
    approvalStatus: asString(value.approvalStatus) ?? 'pending',
    profileComplete: value.profileComplete === true,
    isAdmin: value.isAdmin === true,
  };
}

export async function fetchDashboard(year: number, month: number): Promise<PersonalDashboard> {
  const { data, error } = await supabase.rpc('get_my_dashboard', { p_year: year, p_month: month });
  if (error) throw error;
  return parseDashboard(data);
}

export async function fetchHistory(
  year: number,
  month: number,
  page: number,
): Promise<ChargingHistory> {
  const { data, error } = await supabase.rpc('get_my_charging_history', {
    p_year: year,
    p_month: month,
    p_page: page,
    p_page_size: 10,
  });
  if (error) throw error;
  return parseHistory(data);
}

export async function fetchProfile(): Promise<DriverProfile> {
  const { data, error } = await supabase.rpc('get_my_profile');
  if (error) throw error;
  return parseProfile(data);
}

export async function updateProfileName(firstName: string, lastName: string): Promise<DriverProfile> {
  const { data, error } = await supabase.rpc('update_my_name', {
    p_first_name: firstName,
    p_last_name: lastName,
  });
  if (error) throw error;
  return parseProfile(data);
}

export async function updateProfilePhone(phone: string): Promise<DriverProfile> {
  const { data, error } = await supabase.rpc('update_my_phone', {
    p_phone: phone,
  });
  if (error) throw error;
  return parseProfile(data);
}

export async function updateProfilePlate(vehiclePlate: string): Promise<DriverProfile> {
  const { data, error } = await supabase.rpc('update_my_vehicle_plate', {
    p_vehicle_plate: vehiclePlate,
  });
  if (error) throw error;
  return parseProfile(data);
}

export async function requestAccountDeletion(): Promise<void> {
  const { error } = await supabase.rpc('request_account_deletion');
  if (error) throw error;
}
