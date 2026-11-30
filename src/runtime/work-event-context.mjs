import { createHash } from 'node:crypto';
import { coordinationAuthorityChanged, coordinationContextChanged } from './coordination.mjs';
import { ticketBusinessStatus } from './ticket-observation.mjs';

export const workEventContextVersion = 1;
export const workEventContextContract = Object.freeze({ kind: 'work-event', version: workEventContextVersion });
export const isWorkResultEvent = event => event?.requiresCoordination === true && ['result', 'report', 'ended'].includes(event.kind);
export const workEventDigest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** A proven terminal producer's cleanup is not new work for its result notice. */
export function workEventTicketStatus(store, meta, anchor) {
  const completedProducer = anchor?.kind === 'worker' && ['ready', 'dropped', 'blocked', 'failed'].includes(anchor.reportState) &&
    ['domainId', 'assignmentId', 'runId'].every(key => typeof anchor[key] === 'string' && anchor[key].length > 0);
  const active = store.listMeta('execution').some(({ key, value }) => {
    if (key !== 'execution' && !/^execution:\d+$/.test(key) || value.publicId !== meta.id) return false;
    const producerCleanup = completedProducer && value.ticketId === anchor.domainId &&
      value.assignmentId === anchor.assignmentId && value.runId === anchor.runId &&
      value.resultCommitted === true && !value.backgroundHeld;
    return !producerCleanup;
  });
  return active ? 'running' : ticketBusinessStatus(store, meta);
}

/** Host-owned reads, never a model's claim about which information it used. */
export function createWorkEventDependencies() {
  const entries = new Map();
  const verify = authority => {
    for (const entry of entries.values()) {
      if (entry.authority !== authority) continue;
      const { resource, id, read, version } = entry, currentVersion = workEventDigest(read());
      if (currentVersion !== version) throw authority
        ? coordinationAuthorityChanged(resource, id, { previousVersion: version, currentVersion })
        : coordinationContextChanged(resource, id, version, currentVersion);
    }
    return true;
  };
  return {
    read(resource, id, read, { authority = false } = {}) {
      const key = JSON.stringify([resource, id]);
      if (entries.has(key)) throw new Error('Duplicate work-event dependency');
      const value = read(), version = workEventDigest(value);
      entries.set(key, { resource, id, read, version, authority });
      return structuredClone(value);
    },
    verifyAuthority() { return verify(true); },
    verify() { verify(true); return verify(false); },
    records() { return [...entries.values()].map(({ resource, id, version }) => ({ resource, id, version })); },
  };
}

function unavailable(resource, id) {
  return Object.assign(new Error(`Work-event ${resource} identity cannot be verified`), {
    code: 'WORK_EVENT_IDENTITY_UNAVAILABLE', failureKind: 'inspection',
    contextChange: { resource, id, changeKind: 'identity', previousVersion: null, currentVersion: null },
  });
}

/** Bind the producer's persisted identities without interpreting report prose. */
export function workEventAnchor(store, event) {
  if (!event.ticketId) return { kind: 'event', eventId: event.id };
  const meta = store.getMeta(`ticket:${event.ticketId}`), refs = event.references ?? {};
  if (!meta || !store.tickets.get(meta.domainId)) throw unavailable('ticket', event.ticketId);
  const boundDomains = () => store.listMeta('public:').filter(row => row.value === meta.id)
    .map(row => store.tickets.get(row.key.slice('public:'.length))).filter(Boolean);
  const domainFor = predicate => {
    const domains = refs.domainId ? [store.tickets.get(refs.domainId)].filter(Boolean) : boundDomains().filter(predicate);
    if (domains.length !== 1 || store.getMeta(`public:${domains[0].id}`) !== meta.id || !predicate(domains[0])) throw unavailable('domain', refs.domainId ?? meta.id);
    return domains[0];
  };
  if (refs.runId || refs.assignmentId) {
    if (!refs.runId || !refs.assignmentId) throw unavailable('execution', event.id);
    const domain = domainFor(value => value.assignments.some(item => item.id === refs.assignmentId));
    const reports = (meta.reportsV2 ?? []).filter(report => report.runId === refs.runId && report.state !== 'progress' &&
      (!refs.reportState || report.state === refs.reportState) &&
      (!report.domainId || report.domainId === domain.id) && (!report.assignmentId || report.assignmentId === refs.assignmentId));
    if (reports.length !== 1 || refs.reportState && reports[0].state !== refs.reportState || reports[0].summary.slice(0, 16000) !== event.text) throw unavailable('report', refs.runId);
    return { kind: 'worker', domainId: domain.id, assignmentId: refs.assignmentId, runId: refs.runId,
      reportState: reports[0].state, reportAt: reports[0].at ?? null, reportVersion: workEventDigest(reports[0]) };
  }
  if (refs.reviewRequestId) {
    const request = store.getMeta(`review-request:${refs.reviewRequestId}`);
    if (!request || request.ticketId !== meta.id || (request.actionId ?? null) !== (refs.reviewActionId ?? null)) throw unavailable('review', refs.reviewRequestId);
    const legacyPrefix=`review-attention:${request.id}:`;
    const legacyCycle=event.id.startsWith(legacyPrefix)?event.id.slice(legacyPrefix.length):null;
    const cycle=refs.reviewRetryCycle??(legacyCycle!==null&&/^(0|[1-9][0-9]*)$/.test(legacyCycle)?Number(legacyCycle):null);
    if(!Number.isSafeInteger(cycle)||cycle<0||cycle!==(request.retryCycle??0)||refs.reviewState&&refs.reviewState!==request.status)throw unavailable('review-cycle',refs.reviewRequestId);
    const domainId = refs.domainId ?? request.domainId;
    const domains = domainId ? [store.tickets.get(domainId)].filter(Boolean) : boundDomains();
    if (domains.length !== 1 || store.getMeta(`public:${domains[0].id}`) !== meta.id) throw unavailable('review-domain', refs.reviewRequestId);
    return { kind: 'review', domainId: domains[0].id, reviewRequestId: request.id, reviewActionId: request.actionId ?? null,
      state: request.status, retryCycle: request.retryCycle ?? 0, version: workEventDigest({ status: request.status, actionId: request.actionId,
        retryCycle: request.retryCycle ?? 0, exhausted: request.exhausted, error: request.error }) };
  }
  if (event.kind === 'ended') {
    const domain = domainFor(value => !!value.ended);
    return { kind: 'ended', domainId: domain.id, terminationVersion: workEventDigest(domain.ended) };
  }
  // General host reports have no execution claim. Their current target is a
  // dependency, not fabricated evidence that a particular Worker completed.
  const domain = refs.domainId ? domainFor(value => value.id === refs.domainId) : store.tickets.get(meta.domainId);
  return { kind: 'host', domainId: domain.id };
}

export function workEventModelFacts(event) {
  return structuredClone({ id: event.id, kind: event.kind, text: event.text, version: event.version,
    ...(event.ticketId ? { ticketId: event.ticketId } : {}),
    ...(event.actor ? { actor: event.actor } : {}), ...(event.source ? { source: event.source } : {}),
    ...(event.references ? { references: event.references } : {}), requiresCoordination: event.requiresCoordination });
}
