/** One execution attempt's deadline. Cleanup retains ownership after it expires. */
// Internal adapter evidence. Never serialized as part of a business report.
export const EXECUTION_COMPLETED = Symbol('native execution completed before cleanup');
export const EXECUTION_CONTINUING = Symbol('execution continues after native cleanup');
// Runtime metadata, never part of persisted execution settings or capabilities.
export const EXECUTION_TIMEOUT_MS = Symbol('effective driver execution timeout');
// Host-only factory for a run-scoped managed-tool capability. Never model supplied.
export const EXECUTION_SCOPE = Symbol('bind managed tools to admitted execution');
const receipts = new WeakMap();
export function copyExecutionReceipt(source, result) {
  const completedAt = typeof source === 'number' ? source : source && typeof source === 'object' ? receipts.get(source) : undefined;
  if (completedAt !== undefined && result && typeof result === 'object') receipts.set(result, completedAt);
  return result;
}
export async function captureExecutionReceipt(runTurn, turn) {
  turn.input?.[EXECUTION_CONTINUING]?.();
  let completedAt;
  const value = await runTurn({ ...turn, input: { ...turn.input, [EXECUTION_COMPLETED]: at => {
    turn.input?.[EXECUTION_COMPLETED]?.(at); completedAt = at;
  } } });
  return copyExecutionReceipt(completedAt, value);
}
export class ExecutionBudgetExhausted extends Error {
  constructor(phase = 'execution') {
    super(`Execution time budget exhausted during ${phase}`);
    this.name = 'ExecutionBudgetExhausted'; this.code = 'EXECUTION_BUDGET_EXHAUSTED';
    this.failureKind = 'exhausted'; this.retryable = false; this.exhausted = true; this.phase = phase;
  }
}
export function createExecutionBudget({ deadlineAt, timeoutMs, signal, now = Date.now } = {}) {
  let deadline = Infinity;
  if (deadlineAt !== undefined) {
    if (typeof deadlineAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(deadlineAt) || !Number.isFinite(Date.parse(deadlineAt))) throw new TypeError('deadlineAt must be a UTC ISO timestamp');
    deadline = Date.parse(deadlineAt);
    if (new Date(deadline).toISOString() !== deadlineAt.replace(/(?<=:\d{2})Z$/, '.000Z')) throw new TypeError('deadlineAt must be a valid UTC ISO timestamp');
  }
  if (timeoutMs !== undefined) {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new TypeError('Execution timeoutMs must be non-negative');
    deadline = Math.min(deadline, now() + timeoutMs);
  }
  let controller, timer, disposed = false, completedAt;
  const cancel = () => controller?.abort(signal.reason);
  const check = (phase = 'execution') => {
    signal?.throwIfAborted();
    if (now() >= deadline) throw new ExecutionBudgetExhausted(phase);
    if (controller?.signal.aborted) throw controller.signal.reason;
  };
  const arm = () => {
    if (disposed || completedAt !== undefined || !controller || controller.signal.aborted || !Number.isFinite(deadline)) return;
    const remaining = deadline - now();
    if (remaining <= 0) controller.abort(new ExecutionBudgetExhausted());
    else { timer = setTimeout(arm, Math.min(remaining, 2 ** 31 - 1)); timer.unref?.(); }
  };
  const budget = {
    deadlineAt: Number.isFinite(deadline) ? new Date(deadline).toISOString() : undefined,
    check,
    complete(at = now()) {
      check('native-result');
      if (!Number.isFinite(at) || at >= deadline || at > now()) throw new ExecutionBudgetExhausted('native-result');
      completedAt = at; clearTimeout(timer); return at;
    },
    resume() { check('execution-continue'); completedAt = undefined; clearTimeout(timer); arm(); },
    checkResult(value, phase = 'execution-result') {
      signal?.throwIfAborted();
      const receipt = value && typeof value === 'object' ? receipts.get(value) : undefined;
      if (receipt !== undefined && receipt < deadline) return;
      check(phase);
    },
    finish(value) { return copyExecutionReceipt(completedAt, value); },
    get completed() { return completedAt !== undefined; },
    remaining(phase) { check(phase); return deadline - now(); },
    input(input, phase) {
      const remaining = budget.remaining(phase);
      return { ...input, ...(Number.isFinite(remaining) ? { deadlineAt: budget.deadlineAt, timeoutMs: Math.min(input.timeoutMs ?? Infinity, remaining) } : {}) };
    },
    get signal() {
      if (!controller) {
        controller = new AbortController();
        if (signal?.aborted) controller.abort(signal.reason);
        else if (!disposed) signal?.addEventListener('abort', cancel, { once: true });
        if (!disposed && Number.isFinite(deadline) && !controller.signal.aborted) {
          arm();
        }
      }
      return controller.signal;
    },
    dispose() { disposed = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel); },
  };
  return budget;
}

/** Native execution owns its cleanup; this wrapper never races it or releases its owner early. */
export async function withExecutionBudget(input, timeoutMs, work) {
  const budget = createExecutionBudget({ deadlineAt: input.deadlineAt,
    timeoutMs: input.timeoutMs === undefined ? timeoutMs : Math.min(input.timeoutMs, timeoutMs ?? Infinity), signal: input.signal });
  try {
    budget.check('launch');
    const result = await work({ ...budget.input(input, 'launch'), signal: budget.signal,
      [EXECUTION_COMPLETED]: at => { const completedAt = budget.complete(at); input[EXECUTION_COMPLETED]?.(completedAt); },
    }, budget);
    const stamped = budget.finish(result);
    if (budget.completed) budget.checkResult(stamped);
    else budget.check('execution-result');
    return stamped;
  } catch (error) {
    // A native abort may erase the signal's typed cause. Restore it only after
    // the native promise has completed its cleanup.
    if (budget.signal.reason instanceof ExecutionBudgetExhausted) throw budget.signal.reason;
    if (!budget.completed && !input.signal?.aborted) budget.check('native-failure');
    throw error;
  } finally { budget.dispose(); }
}
