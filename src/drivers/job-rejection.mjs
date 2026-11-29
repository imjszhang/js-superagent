// Stable public diagnostics shared by native bridges; private host messages stay local.
export function jobRejection(error) {
  if (error?.name === 'AbortError') return { category: 'execution-cancelled', hint: 'This execution was cancelled. Do not launch more work.' };
  const [category, hint] = {
    EXECUTION_BUDGET_EXHAUSTED: ['execution-expired', 'This execution has expired. Do not retry or wait for capacity; report the expired execution.'],
    MISSING_EXECUTION_BUDGET: ['configuration', 'Managed tools require a finite host execution budget. Ask the host to configure the executor.'],
    JOB_EXECUTION_INACTIVE: ['execution-inactive', 'This turn is no longer active. Do not start or resume work from it.'],
    JOB_EXECUTION_CANCELLED: ['execution-cancelled', 'The parent execution was cancelled. Do not launch more work.'],
    JOB_DEPTH_LIMIT: ['job-depth-limit', 'The permitted child-task depth has been reached. Do not create another nested task.'],
    JOB_COUNT_LIMIT: ['job-limit', 'The configured job count has been reached. Report the limit; waiting does not restore the count.'],
    JOB_ACTIVE_CAPACITY: ['capacity', 'The configured concurrent job capacity is full. Inspect or wait for existing work.'],
  }[error?.code] ?? [];
  return category ? { category, hint } : null;
}
