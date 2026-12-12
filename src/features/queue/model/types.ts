export type ChargerState = 'free' | 'waiting' | 'charging' | 'overdue';

export type WaitingDriver = {
  id: string;
  position: number;
  displayName: string;
  firstName: string;
  lastName: string;
  joinedAt: string;
};

export type ActiveSession = {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  chargingStartedAt: string;
  plannedDepartureAt: string;
};

export type MyQueueState = {
  id: string;
  status: 'waiting' | 'charging';
  firstName: string;
  lastName: string;
  position: number | null;
};

export type QueueSnapshot = {
  serverNow: string;
  chargerState: ChargerState;
  active: ActiveSession | null;
  waiting: WaitingDriver[];
  me: MyQueueState | null;
};

export type AdminWaitingEntry = {
  id: string;
  position: number;
  displayName: string;
  joinedAt: string;
  status: string;
};

export type AdminActiveSession = {
  id: string;
  displayName: string;
  chargingStartedAt: string;
  plannedDepartureAt: string;
  status: string;
};

export type AdminAuditEntry = {
  id: string;
  action: string;
  targetDisplayName: string | null;
  createdAt: string;
  details: unknown;
};

export type AdminDashboard = {
  waiting: AdminWaitingEntry[];
  active: AdminActiveSession | null;
  audit: AdminAuditEntry[];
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

function parseWaiting(value: unknown): WaitingDriver | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const position = asNumber(value.position);
  const displayName = asString(value.displayName);
  const firstName = asString(value.firstName);
  const lastName = asString(value.lastName);
  const joinedAt = asString(value.joinedAt);
  if (!id || position === null || !displayName || !firstName || !lastName || !joinedAt) {
    return null;
  }
  return { id, position, displayName, firstName, lastName, joinedAt };
}

function parseActive(value: unknown): ActiveSession | null {
  if (value === null) return null;
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const displayName = asString(value.displayName);
  const firstName = asString(value.firstName);
  const lastName = asString(value.lastName);
  const chargingStartedAt = asString(value.chargingStartedAt);
  const plannedDepartureAt = asString(value.plannedDepartureAt);
  if (!id || !displayName || !firstName || !lastName || !chargingStartedAt || !plannedDepartureAt) {
    return null;
  }
  return { id, displayName, firstName, lastName, chargingStartedAt, plannedDepartureAt };
}

function parseMe(value: unknown): MyQueueState | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const status = value.status === 'waiting' || value.status === 'charging' ? value.status : null;
  const firstName = asString(value.firstName);
  const lastName = asString(value.lastName);
  const position = value.position === null ? null : asNumber(value.position);
  if (!id || !status || !firstName || !lastName) return null;
  return { id, status, firstName, lastName, position };
}

export function parseQueueSnapshot(value: unknown): QueueSnapshot {
  if (!isRecord(value)) {
    throw new Error('SNAPSHOT_INVALID');
  }
  const serverNow = asString(value.serverNow);
  const state = value.chargerState;
  if (
    !serverNow ||
    (state !== 'free' && state !== 'waiting' && state !== 'charging' && state !== 'overdue')
  ) {
    throw new Error('SNAPSHOT_INVALID');
  }
  if (!Array.isArray(value.waiting)) {
    throw new Error('SNAPSHOT_INVALID');
  }
  const waiting = value.waiting.map(parseWaiting);
  if (waiting.some((item) => item === null)) {
    throw new Error('SNAPSHOT_INVALID');
  }
  const active = value.active === null ? null : parseActive(value.active);
  if (value.active !== null && active === null) {
    throw new Error('SNAPSHOT_INVALID');
  }
  return {
    serverNow,
    chargerState: state,
    active,
    waiting: waiting.filter((item): item is WaitingDriver => item !== null),
    me: parseMe(value.me),
  };
}

export function containsPrivateIdentifier(value: unknown): boolean {
  const serialized = JSON.stringify(value);
  return /user_id|userId|admin_user_id|profile_id/.test(serialized);
}

function parseAdminWaiting(value: unknown): AdminWaitingEntry | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const position = asNumber(value.position);
  const displayName = asString(value.displayName);
  const joinedAt = asString(value.joinedAt);
  const status = asString(value.status);
  if (!id || position === null || !displayName || !joinedAt || !status) return null;
  return { id, position, displayName, joinedAt, status };
}

function parseAdminActive(value: unknown): AdminActiveSession | null {
  if (value === null) return null;
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const displayName = asString(value.displayName);
  const chargingStartedAt = asString(value.chargingStartedAt);
  const plannedDepartureAt = asString(value.plannedDepartureAt);
  const status = asString(value.status);
  if (!id || !displayName || !chargingStartedAt || !plannedDepartureAt || !status) return null;
  return { id, displayName, chargingStartedAt, plannedDepartureAt, status };
}

function parseAudit(value: unknown): AdminAuditEntry | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const action = asString(value.action);
  const createdAt = asString(value.createdAt);
  if (!id || !action || !createdAt) return null;
  return {
    id,
    action,
    targetDisplayName: asString(value.targetDisplayName),
    createdAt,
    details: value.details,
  };
}

export function parseAdminDashboard(value: unknown): AdminDashboard {
  if (!isRecord(value) || !Array.isArray(value.waiting) || !Array.isArray(value.audit)) {
    throw new Error('SNAPSHOT_INVALID');
  }
  const waiting = value.waiting.map(parseAdminWaiting);
  const audit = value.audit.map(parseAudit);
  if (waiting.some((item) => item === null) || audit.some((item) => item === null)) {
    throw new Error('SNAPSHOT_INVALID');
  }
  const active = value.active === null || value.active === undefined ? null : parseAdminActive(value.active);
  if (value.active && active === null) {
    throw new Error('SNAPSHOT_INVALID');
  }
  return {
    waiting: waiting.filter((item): item is AdminWaitingEntry => item !== null),
    active,
    audit: audit.filter((item): item is AdminAuditEntry => item !== null),
  };
}
