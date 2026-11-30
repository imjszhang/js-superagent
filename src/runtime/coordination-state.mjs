import { createHash } from 'node:crypto';
import { AssessmentContextChanged } from './assessment-refresh.mjs';

const digest = value => createHash('sha256').update(String(value)).digest('hex');
const safeText = (value, max = 1000) => String(value ?? '').split(/[\r\n]/, 1)[0]
  .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
  .replace(/\b(api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret)\s*[:=]\s*\S+/gi, '$1=[redacted]')
  .replace(/https?:\/\/[^\s]+/gi, '[url]')
  .replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
const identifier = value => value == null ? null :
  typeof value === 'string' && /^[a-zA-Z0-9_.:/@-]{1,256}$/.test(value) && !/https?:\/\//i.test(value)
    ? value : `sha256:${digest(value)}`;
const version = value => value == null ? null :
  typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value) ? value : `sha256:${digest(value)}`;

/** Only allowlisted metadata is persisted; never serialize an Error or its input. */
export function coordinationConflictDetails(change) {
  if (!change || typeof change !== 'object') return undefined;
  return {
    resource: identifier(change.resource), id: identifier(change.id),
    changeKind: identifier(change.changeKind ?? 'context'),
    previousVersion: version(change.previousVersion), currentVersion: version(change.currentVersion),
  };
}

export function coordinationContextChanged(resource, id, previousVersion, currentVersion, { changeKind = 'context', message } = {}) {
  const error = new AssessmentContextChanged('coordination-dependency');
  if (message) error.message = safeText(message);
  Object.assign(error, { code: 'COORDINATION_CONTEXT_CHANGED', failureKind: 'stale', retryable: true,
    contextChange: coordinationConflictDetails({ resource, id, previousVersion, currentVersion, changeKind }) });
  return error;
}

export class CoordinationAuthorityChanged extends Error {
  constructor(resource, id, { code = 'COORDINATION_AUTHORITY_CHANGED', message = 'Coordination authority is no longer current', previousVersion = null, currentVersion = null } = {}) {
    super(safeText(message)); this.name = 'CoordinationAuthorityChanged';
    Object.assign(this, { code: identifier(code), failureKind: 'authority', retryable: false,
      contextChange: coordinationConflictDetails({ resource, id, previousVersion, currentVersion, changeKind: 'authority' }) });
  }
}
export const coordinationAuthorityChanged = (resource, id, options) => new CoordinationAuthorityChanged(resource, id, options);

export function coordinationFailureDiagnostic(event, { at, reason, failureKind, retryable = false, diagnostic = {} }) {
  const conflict = coordinationConflictDetails(diagnostic?.contextChange);
  const counts=diagnostic?.routingAttempts;
  const routingAttempts=counts&&Number.isSafeInteger(counts.turnCalls)&&counts.turnCalls>=0&&Number.isSafeInteger(counts.formatCorrections)&&counts.formatCorrections>=0&&counts.formatCorrections<=2&&counts.formatCorrections<=counts.turnCalls
    ? {turnCalls:counts.turnCalls,formatCorrections:counts.formatCorrections}:undefined;
  return {
    at, kind: 'failure', eventId: event.id, attempt: event.attempts, generation: event.generation ?? 0,
    failureKind, error: safeText(reason, 4000) || 'Coordination failed', retryable,
    ...(diagnostic?.code ? { code: identifier(diagnostic.code) } : {}),
    ...(diagnostic?.runId ? { runId: identifier(diagnostic.runId) } : {}),
    phase: identifier(diagnostic?.phase ?? event.routing?.phase ?? (event.contextContract ? 'work-event' : 'coordination')),
    ...(conflict ? { conflict } : {}),
    ...(routingAttempts ? { routingAttempts } : {}),
  };
}

function retainedDiagnostic(event) {
  if (!event.error && !event.failureKind && !event.lastConflict) return undefined;
  return {
    source: 'retained-event-state',
    ...(event.error ? { error: safeText(event.error, 4000) } : {}),
    ...(event.failureKind ? { failureKind: identifier(event.failureKind) } : {}),
    ...(event.lastConflict ? { conflict: coordinationConflictDetails(event.lastConflict) } : {}),
    // This is the timestamp attached to the old record, not a fabricated failure time.
    ...(event.updatedAt ? { recordedAt: event.updatedAt } : {}),
    generation: event.generation ?? 0, attempt: event.attempts ?? 0,
  };
}
function alreadyArchived(event) {
  return (event.history ?? []).some(item => item.kind === 'failure' && item.generation === (event.generation ?? 0) &&
    item.error === (safeText(event.error, 4000) || 'Coordination failed') && item.failureKind === event.failureKind);
}

/** Preserve legacy diagnostics before a new state transition clears current fields. */
export function clearCoordinationFailure(event, { at } = {}) {
  const next = { ...event };
  const retained = retainedDiagnostic(event);
  if (retained && !alreadyArchived(event)) {
    next.history = [...(event.history ?? []), { kind: 'diagnostic-archived', ...(at ? { at } : {}), ...retained }];
  }
  delete next.error; delete next.failureKind; delete next.lastConflict;
  return next;
}

/** Shared by generic completion and explicit routing; never touches an Outbox. */
export function completeCoordinationEvent(event, patch = {}) {
  const clean = clearCoordinationFailure(event, { at: patch.completedAt });
  const next = { ...clean, ...patch, history: clean.history ?? [],
    status: 'completed', attemptActive: false, nextAt: null };
  // Callers may pass a spread of an older event; completion must never restore its errors.
  delete next.error; delete next.failureKind; delete next.lastConflict;
  return next;
}

/** Pure display projection. Existing state and delivery evidence remain unchanged. */
export function coordinationEventView(event) {
  const view = structuredClone(event);
  if (['completed', 'recorded'].includes(event.status) || event.status === 'pending' && event.attemptActive) {
    const retained = retainedDiagnostic(event);
    if (retained) view.historicalDiagnostics = [...(view.historicalDiagnostics ?? []), retained];
    delete view.error; delete view.failureKind; delete view.lastConflict;
  }
  return view;
}
