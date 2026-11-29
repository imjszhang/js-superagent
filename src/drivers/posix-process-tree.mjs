import { execFile } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const readSnapshot = () => new Promise((resolve, reject) => execFile('ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart='],
  { encoding: 'utf8', timeout: 1000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }, (error, stdout) => error ? reject(error) : resolve(stdout)));

// Reject a partial or malformed snapshot before touching trusted ownership.
export function parseProcessSnapshot(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Empty process snapshot');
  const seen = new Set();
  return text.trim().split('\n').map(line => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!match) throw new Error('Malformed process snapshot');
    const [, pidText, ppidText, pgidText, state, rawBirth] = match;
    const birth = rawBirth.trim().replace(/\s+/g, ' ');
    const pid = Number(pidText), ppid = Number(ppidText), pgid = Number(pgidText);
    if (![pid, ppid, pgid].every(Number.isSafeInteger) || pid < 1 || ppid < 0 || pgid < 0 || seen.has(pid) || !/^\w{3} \w{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(birth) || !Number.isFinite(Date.parse(birth))) throw new Error('Invalid process snapshot identity');
    seen.add(pid); return { pid, ppid, pgid, state, birth };
  });
}

// Cooperative cleanup, not kernel containment of intentionally hidden daemons.
// Dependencies are injectable for PID reuse/unknown tests without signalling real PIDs.
export class PosixProcessTree {
  constructor(pid, { snapshot, onSnapshot, read = readSnapshot, kill = process.kill.bind(process), now = () => performance.now(), sleep = pause } = {}) {
    this.pid = pid; this.onSnapshot = onSnapshot; this.descendants = new Map(); this.groups = new Map(); this.closedGroups = new Map(); this.rootBirth = null;
    this.sequence = 0; this.importedSequence = -1; this.importRevision = 0;
    this.sealed = !pid; this.bound = !pid; this.fresh = false; this.read = read; this.kill = kill; this.now = now; this.sleep = sleep;
    if (snapshot) this.importSnapshot(snapshot);
  }
  exportSnapshot() {
    return { version: 2, sequence: this.sequence, pid: this.pid, rootBirth: this.rootBirth, sealed: this.sealed,
      descendants: [...this.descendants], groups: [...this.groups], closedGroups: [...this.closedGroups].flatMap(([pid, births]) => [...births].map(birth => [pid, birth])) };
  }
  importSnapshot(value) {
    if (!value || value.version !== 2 || !Number.isSafeInteger(value.sequence) || value.sequence < 0 || value.pid !== this.pid || typeof value.sealed !== 'boolean' ||
      !(typeof value.rootBirth === 'string' && Number.isFinite(Date.parse(value.rootBirth)) || value.rootBirth === null && value.sealed) ||
      !Array.isArray(value.descendants) || !Array.isArray(value.groups) || !Array.isArray(value.closedGroups)) throw new Error('Invalid process ownership snapshot');
    const entries = [...value.descendants, ...value.groups, ...value.closedGroups];
    if (entries.some(entry => !Array.isArray(entry) || entry.length !== 2 || !Number.isSafeInteger(entry[0]) || entry[0] <= 1 || entry[0] === process.pid || typeof entry[1] !== 'string' || !Number.isFinite(Date.parse(entry[1])))) throw new Error('Invalid tracked process identity');
    if (this.bound && this.rootBirth !== value.rootBirth) throw new Error('Process root identity changed');
    // This private IPC channel has one owner. A later owner observation may
    // authorize a new descendant using the same PID, but an older frame cannot.
    if (value.sequence <= this.importedSequence) return;
    this.importedSequence = value.sequence; this.importRevision++;
    this.bound = true; this.rootBirth = value.rootBirth; this.sealed ||= value.sealed;
    for (const [pid, birth] of value.closedGroups) {
      this.#retireGroup(pid, birth);
      if (this.groups.get(pid) === birth) this.groups.delete(pid);
    }
    // Merge previously observed descendants: a later fresh scan prunes dead ones.
    for (const [pid, birth] of value.descendants) if (!(pid === this.pid && (this.sealed || birth !== this.rootBirth))) this.descendants.set(pid, birth);
    for (const [pid, birth] of value.groups) if (!this.#groupRetired(pid, birth) && !(pid === this.pid && (this.sealed || birth !== this.rootBirth))) this.groups.set(pid, birth);
    this.fresh = false;
  }
  #retireGroup(pid, birth) {
    if (birth === null) return; // An unbound, sealed root never authorized a group.
    if (!this.closedGroups.has(pid)) this.closedGroups.set(pid, new Set());
    this.closedGroups.get(pid).add(birth);
  }
  #groupRetired(pid, birth) { return this.closedGroups.get(pid)?.has(birth) ?? false; }
  scan() {
    if (this.scanning) return this.scanning;
    this.scanning = this.#scan().finally(() => { this.scanning = undefined; });
    return this.scanning;
  }
  async freshScan() {
    // A scan begun before cleanup is not evidence about the cleanup boundary.
    if (this.scanning) await this.scanning;
    return this.scan();
  }
  async #scan() {
    this.fresh = false;
    if (!this.pid) { this.fresh = true; return true; }
    try {
      const importedAtStart = this.importRevision;
      const rows = parseProcessSnapshot(await this.read());
      // A snapshot already in flight cannot disprove identities received later.
      // Preserve the newer transfer and obtain another OS observation instead.
      if (this.importRevision !== importedAtStart) return false;
      const active = new Map(rows.filter(row => !row.state.startsWith('Z')).map(row => [row.pid, row]));
      const root = active.get(this.pid);
      if (!this.bound) {
        if (!root) {
          // If the initial root is already gone but its group survives, identity
          // is unknown. Retain ownership; never adopt that group by number alone.
          if (rows.some(row => row.pgid === this.pid && !row.state.startsWith('Z'))) { this.initialMissing = true; return false; }
          this.bound = true; this.sealed = true;
        } else {
          if (this.initialMissing) return false;
          this.rootBirth = root.birth; this.bound = true;
        }
      }
      const tracked = new Map([...this.descendants].filter(([pid, birth]) => active.get(pid)?.birth === birth));
      const groups = new Map(this.groups);
      if (!this.sealed && root?.birth === this.rootBirth) { tracked.set(this.pid, this.rootBirth); groups.set(this.pid, this.rootBirth); }
      if (root && root.birth !== this.rootBirth) { this.sealed = true; groups.delete(this.pid); this.#retireGroup(this.pid, this.rootBirth); }
      for (const [pgid, birth] of groups) {
        if (active.has(pgid) && active.get(pgid).birth !== birth || !rows.some(row => row.pgid === pgid && !row.state.startsWith('Z'))) { groups.delete(pgid); this.#retireGroup(pgid, birth); }
      }
      let changed;
      do {
        changed = false;
        for (const row of active.values()) {
          if (row.pid === process.pid || row.pid === this.pid && (this.sealed || row.birth !== this.rootBirth)) continue;
          if (!tracked.has(row.pid) && (tracked.has(row.ppid) || groups.has(row.pgid))) {
            tracked.set(row.pid, row.birth); changed = true;
          }
          if (tracked.has(row.pid) && row.pgid === row.pid && !this.#groupRetired(row.pid, row.birth) && !groups.has(row.pid)) { groups.set(row.pid, row.birth); changed = true; }
        }
      } while (changed);
      // Once a root/group is completely gone, numeric reuse cannot revive it.
      if (!tracked.size && !groups.size) this.sealed = true;
      this.descendants = tracked; this.groups = groups; this.fresh = true; this.sequence++;
      try { this.onSnapshot?.(this.exportSnapshot()); } catch { /* An unavailable observer cannot invalidate the OS snapshot. */ }
      return true;
    } catch { return false; }
  }
  signal(signal) {
    if (!this.fresh) return false;
    // Individual verified identities avoid signalling unobserved group members.
    // ps/kill remains cooperative; there is no atomic PID handle on POSIX here.
    for (const pid of this.descendants.keys()) if (pid !== process.pid) { try { this.kill(pid, signal); } catch {} }
    this.fresh = false; return true;
  }
  stop(killGraceMs) {
    if (!this.stopping) this.stopping = this.#stop(Number.isFinite(killGraceMs) ? Math.max(0, killGraceMs) : 1000);
    return this.stopping;
  }
  async #stop(grace) {
    let termAt;
    for (;;) {
      if (await this.freshScan()) {
        if (!this.descendants.size) return;
        termAt ??= this.now();
        this.signal(this.now() - termAt >= grace ? 'SIGKILL' : 'SIGTERM');
      }
      await this.sleep(25);
    }
  }
}
