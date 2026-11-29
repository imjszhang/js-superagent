import { openProjectObserver, projectObserverCapabilities, type TicketStatus, type HostReference } from 'js-superagent';

const version: 1 = projectObserverCapabilities().version;
const observer = openProjectObserver({ projectRoot: '/example' });
const reference: HostReference = { producer: 'host', taskId: 'task', runId: 'run', kind: 'report' };
const ticket = observer.readTicket('ticket');
const status: TicketStatus = ticket.status;
const matches: string[] = observer.findTicketsByHostReferences([reference])[0]!.matches.map(value => value.id);
const configured: boolean = observer.readNotificationConfiguration().coordinator.assessorConfigured;
const preview = observer.previewHostFacts({ scope: 'project', producer: 'host', key: 'task', sourceVersion: '1', observedAt: '2026-11-29T00:00:00.000Z', facts: {} });
if (preview.status !== 'would-store') { const timestamp: string = preview.record.recordedAt; void timestamp; }
observer.assertCurrent(); observer.listJobs('ticket'); observer.inspectWorkspace('ticket');
observer.watchChanges(async () => { observer.readTicket('ticket'); }, { onError: error => { void error; } });
observer.close();
// @ts-expect-error Observation never grants a mutation API.
observer.submit({ text: 'work' });
void [version, status, matches, configured];
