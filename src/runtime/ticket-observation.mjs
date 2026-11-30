import { Effects } from '../effects.mjs';
import { latestAssignment } from '../../dist/core/index.js';

/** Durable work state, independent of a lane still owning process cleanup. */
export function ticketBusinessStatus(store, meta, domain = store.tickets.get(meta.domainId)) {
  if (!domain) throw new Error(`Missing domain ticket: ${meta.domainId}`);
  const assignment = latestAssignment(domain), report = assignment?.report;
  const cancelRequested = domain.ended?.by === 'human', effects = new Effects(store);
  const queued = effects.pending('delivery', domain.id) || effects.pending('launch', assignment?.id);
  return cancelRequested ? 'cancelled' : meta.interrupted ? 'interrupted' : domain.ended ? 'completed'
    : report?.state === 'failed' || report?.state === 'blocked' ? 'failed' : queued ? 'queued'
    : domain.attention || report?.state === 'waiting' ? 'waiting' : report?.state === 'ready' ? 'completed' : 'queued';
}

/** Shared status calculation. Reading state never recovers work or initializes settings. */
export function ticketState(store, meta) {
  const domain = store.tickets.get(meta.domainId);
  if (!domain) throw new Error(`Missing domain ticket: ${meta.domainId}`);
  const execution = store.listMeta('execution').find(row =>
    (row.key === 'execution' || /^execution:\d+$/.test(row.key)) && row.value.publicId === meta.id)?.value;
  const active = !!execution, assignment = latestAssignment(domain), report = assignment?.report;
  const cancelRequested = domain.ended?.by === 'human';
  const status = active ? 'running' : ticketBusinessStatus(store, meta, domain);
  return { domain, assignment, execution, active, report, cancelRequested, status };
}

export function ticketMeta(store, id) {
  if (typeof id !== 'string' || !id.trim()) throw new TypeError('ticketId must be non-empty text');
  const meta = store.getMeta(`ticket:${id}`);
  if (!meta) throw new Error(`Unknown ticket: ${id}`);
  return meta;
}

export function initialDomainId(store, meta) {
  if (meta.initialDomainId && store.getMeta(`public:${meta.initialDomainId}`) === meta.id && store.tickets.get(meta.initialDomainId)) return meta.initialDomainId;
  const domains = store.listMeta('public:').filter(row => row.value === meta.id)
    .map(row => store.tickets.get(row.key.slice('public:'.length))).filter(Boolean)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return domains.length && domains[0].createdAt === meta.createdAt && (!domains[1] || domains[0].createdAt !== domains[1].createdAt) ? domains[0].id : null;
}

export function ticketReference(store, meta) {
  const domain = store.tickets.get(meta.domainId);
  if (!domain) throw new Error(`Missing domain ticket: ${meta.domainId}`);
  return { id: meta.id, domainId: domain.id, assignmentId: latestAssignment(domain)?.id ?? null,
    hostReference: structuredClone(meta.hostReference ?? null),
    hostReferenceDomainId: meta.hostReferenceDomainId ?? null, hostReferenceAssignmentId: meta.hostReferenceAssignmentId ?? null };
}

export function readTicketObservation(store, id) {
  const meta = ticketMeta(store, id), { domain, report, status } = ticketState(store, meta);
  const firstDomainId = initialDomainId(store, meta);
  const records = prefix => store.listMeta(prefix).map(row => row.value).filter(row => row.ticketId === id).sort((a, b) => a.at.localeCompare(b.at));
  return structuredClone({ ...ticketReference(store, meta), status, attentionId: domain.attention?.id ?? null,
    report: report ?? null, initialDomainId: firstDomainId,
    initialAssignmentId: firstDomainId ? store.tickets.get(firstDomainId)?.assignments[0]?.id ?? null : null,
    workspace: meta.workspace ?? null, materialBinding: meta.materialBinding ?? null,
    workspacePreparation: meta.workspacePreparation ?? null,
    workspaceHistory: (meta.sessionHistory ?? []).filter(item => item.kind === 'material-preparation').map(({ id: preparationId, workspace }) => ({ preparationId, workspace })),
    materialObservations: meta.materialObservations ?? [], materialFreshness: meta.materialFreshness ?? null,
    answers: records('attention-answer:'), attentionSnapshots: records('attention-snapshot:') });
}
