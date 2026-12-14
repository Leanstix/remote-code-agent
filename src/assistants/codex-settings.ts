import { depth, setting, type Chosen, type Option, type Setting } from './settings.js';

// Full access is deliberately not offered to someone who is away from the computer.
export const codexPermissions: Option[] = [
  { value: 'ask', label: 'Ask first', about: 'Asks before it changes files or runs anything but simple, known-safe commands.' },
  { value: 'project', label: 'Allow in project', about: 'Works inside the project folder without asking. Asks before going online or anywhere else.' },
  { value: 'auto', label: 'Auto', about: 'Works inside the project folder. A second assistant reviews anything beyond it instead of asking you.' },
  { value: 'read', label: 'Read only', about: 'Looks around without changing anything. Asks before it does more.' },
];
// What Codex reports about a conversation, as far as it is known.
export type CodexState = { model?: string; effort?: string; approvalPolicy?: unknown; approvalsReviewer?: string; sandboxPolicy?: any };

export function codexOverrides(chosen: Chosen, state: CodexState) {
  const inProject = state.sandboxPolicy?.type === 'workspaceWrite' ? state.sandboxPolicy
    : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
  const policies: Record<string, object> = {
    ask: { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandboxPolicy: inProject },
    project: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: inProject },
    auto: { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandboxPolicy: inProject },
    read: { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly', networkAccess: false } },
  };
  return { ...(chosen.model ? { model: chosen.model } : {}), ...(chosen.effort ? { effort: chosen.effort } : {}), ...(chosen.permissions ? policies[chosen.permissions] : {}) };
}

function permissions({ approvalPolicy, approvalsReviewer, sandboxPolicy }: CodexState) {
  if (sandboxPolicy?.type === 'readOnly') return approvalPolicy === 'on-request' && approvalsReviewer === 'user' ? 'read' : undefined;
  if (sandboxPolicy?.type !== 'workspaceWrite') return undefined;
  if (approvalPolicy === 'untrusted') return 'ask';
  return approvalPolicy === 'on-request' ? approvalsReviewer === 'auto_review' ? 'auto' : 'project' : undefined;
}

export function codexSettings(models: any[], chosen: Chosen, state: CodexState): Setting[] {
  const model = chosen.model ?? state.model, current = models.find(item => item.model === model);
  return [
    ...setting('permissions', chosen.permissions ?? permissions(state), codexPermissions),
    ...setting('model', model, models.map(item => ({ value: item.model, label: item.displayName || item.model, about: item.description }))),
    ...setting('effort', chosen.effort ?? state.effort, (current?.supportedReasoningEfforts ?? []).map((item: any) => ({ value: item.reasoningEffort, label: depth(item.reasoningEffort), about: item.description }))),
  ];
}
