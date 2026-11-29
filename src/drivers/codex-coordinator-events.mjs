const MESSAGE_ITEMS = new Set(['agentMessage', 'reasoning', 'userMessage']);
const TOOL_ITEMS = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration', 'collabAgentToolCall']);
const TOOL_REQUESTS = new Set(['item/tool/call', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request']);
const LIFECYCLE = new Set(['item/started', 'item/completed']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const label = value => typeof value === 'string' && /^[A-Za-z\d._:/-]{1,120}$/.test(value) ? value : null;

function rejected(reason, message, frame) {
  return Object.assign(new Error(message), {
    code: 'CODEX_COORDINATOR_EVENT_REJECTED',
    diagnostic: { reason, method: label(frame.method), itemType: label(frame.params?.item?.type) },
  });
}

/** Classification roles accept a small protocol surface, never execution tools. */
export function assertCoordinatorEvent(frame, state) {
  if (Object.hasOwn(frame, 'id')) {
    const forbidden = TOOL_REQUESTS.has(frame.method);
    throw rejected(forbidden ? 'forbidden-capability' : 'unsupported-request', forbidden
      ? 'Coordinator attempted a tool outside its classification role'
      : 'Coordinator received an unsupported App-server request', frame);
  }
  const item = frame.params?.item;
  if (item?.type === 'contextCompaction') {
    // Consume only the role/scope boundary. Native protocol objects are open:
    // completion telemetry and future metadata neither authorize tools nor
    // supply a classification result. Do not validate fields we never consume.
    const params = frame.params;
    if (!LIFECYCLE.has(frame.method) || !object(params) || !object(item) || typeof item.id !== 'string' ||
        typeof params.threadId !== 'string' || typeof params.turnId !== 'string') {
      throw rejected('invalid-control-item', 'Coordinator received an invalid App-server compaction item', frame);
    }
    if (!state.threadId || !state.turnId || params.threadId !== state.threadId || params.turnId !== state.turnId) {
      throw rejected('event-scope-mismatch', 'Coordinator received an App-server compaction item outside the active thread or turn', frame);
    }
    return;
  }
  if (!LIFECYCLE.has(frame.method) || MESSAGE_ITEMS.has(item?.type)) return;
  const forbidden = TOOL_ITEMS.has(item?.type);
  throw rejected(forbidden ? 'forbidden-capability' : 'unsupported-item', forbidden
    ? 'Coordinator attempted a tool outside its classification role'
    : 'Coordinator received an unsupported App-server item', frame);
}
