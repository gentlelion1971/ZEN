// Typed message/task model (owner design directive 2026-12-18).
//
// Root-cause class: one untyped {role, content} bag let internal
// specialist/reminder text and assistant narration be confused with the
// user's request (owner screenshot: demo request appeared replaced by
// "Perfect! Now I'm in drawing specialist mode..." in a user bubble).
// The fix is structural, not a keyword rule: every turn artifact is a
// distinct discriminated type with provenance, and only a UserRequest
// may ever take the provider 'user' role in the main agent loop or
// render as a user bubble. Internal instructions and specialist tasks
// map to 'system'; tool receipts map to 'tool'; assistant narration and
// results map to 'assistant'. The original request id threads through
// puzzle, demo and delegation so alignment is always checked against
// the immutable request the user actually made.
// All code, comments, log messages and docs in this project are English only.
import type { OllamaMessage } from './ollama.js';

export type TurnArtifactKind =
  | 'user-request'
  | 'internal-instruction'
  | 'specialist-task'
  | 'tool-receipt'
  | 'assistant-result';

export interface Provenance {
  /** Immutable id of the original user request this artifact serves. */
  requestId: string;
  /** Who produced it: user, host, model, specialist id, or tool name. */
  createdBy: string;
  /** Optional parent artifact id (delegation/puzzle piece lineage). */
  parentId?: string;
}

export interface UserRequest {
  kind: 'user-request';
  id: string;
  text: string;
  provenance: Provenance & { createdBy: 'user' };
}

export interface InternalInstruction {
  kind: 'internal-instruction';
  id: string;
  text: string;
  /** Why the host injected it: reminder, correction, anchor, guidance. */
  purpose: string;
  provenance: Provenance;
}

export interface SpecialistTaskArtifact {
  kind: 'specialist-task';
  id: string;
  specialistId: string;
  goal: string;
  prompt: string;
  provenance: Provenance;
}

export interface ToolReceipt {
  kind: 'tool-receipt';
  id: string;
  toolName: string;
  ok: boolean;
  summary: string;
  provenance: Provenance;
}

export interface AssistantResult {
  kind: 'assistant-result';
  id: string;
  text: string;
  provenance: Provenance;
}

export type TurnArtifact =
  | UserRequest
  | InternalInstruction
  | SpecialistTaskArtifact
  | ToolReceipt
  | AssistantResult;

let sequence = 0;
const artifactId = (kind: TurnArtifactKind): string =>
  `${kind}-${Date.now().toString(36)}-${(++sequence).toString(36)}`;

export function userRequest(id: string, text: string): UserRequest {
  return Object.freeze({
    kind: 'user-request', id, text,
    provenance: Object.freeze({ requestId: id, createdBy: 'user' as const }),
  });
}

export function internalInstruction(
  request: UserRequest, text: string, purpose: string, createdBy = 'host',
): InternalInstruction {
  return {
    kind: 'internal-instruction', id: artifactId('internal-instruction'), text, purpose,
    provenance: { requestId: request.id, createdBy, parentId: request.id },
  };
}

export function specialistTaskArtifact(
  request: UserRequest, specialistId: string, goal: string, prompt: string,
): SpecialistTaskArtifact {
  return {
    kind: 'specialist-task', id: artifactId('specialist-task'), specialistId, goal, prompt,
    provenance: { requestId: request.id, createdBy: 'model', parentId: request.id },
  };
}

export function toolReceipt(
  request: UserRequest, toolName: string, ok: boolean, summary: string,
): ToolReceipt {
  return {
    kind: 'tool-receipt', id: artifactId('tool-receipt'), toolName, ok, summary,
    provenance: { requestId: request.id, createdBy: toolName, parentId: request.id },
  };
}

export function assistantResult(request: UserRequest, text: string): AssistantResult {
  return {
    kind: 'assistant-result', id: artifactId('assistant-result'), text,
    provenance: { requestId: request.id, createdBy: 'model', parentId: request.id },
  };
}

/** The single place artifacts become provider messages. Only a
 *  UserRequest may take the 'user' role; internal and specialist text
 *  is system context, receipts are tool observations, narration and
 *  results are assistant output. */
export function toModelMessage(artifact: TurnArtifact): OllamaMessage {
  switch (artifact.kind) {
    case 'user-request': return { role: 'user', content: artifact.text };
    case 'internal-instruction': return { role: 'system', content: artifact.text };
    case 'specialist-task': return { role: 'system', content: artifact.prompt };
    case 'tool-receipt':
      return { role: 'tool', content: JSON.stringify({ ok: artifact.ok, tool: artifact.toolName, summary: artifact.summary }) };
    case 'assistant-result': return { role: 'assistant', content: artifact.text };
  }
}

/** Anchor instruction binding every step to the immutable request. */
export function requestAnchor(request: UserRequest): InternalInstruction {
  return internalInstruction(request,
    'Original user request (immutable, verbatim, id ' + request.id + '): ' +
    JSON.stringify(request.text.slice(0, 1000)) +
    '. Internal specialist, puzzle and reminder text is system context, never a user request. ' +
    'Your own narration is assistant output, never a new or replacement user request. ' +
    'Serve the original request through every delegation and correction.',
    'request-anchor');
}

/** Invariants over a turn's artifacts. Throws on any leak/override:
 *  exactly one user request, every artifact serves it, and only the
 *  request itself maps to the provider user role. */
export function assertTurnInvariants(artifacts: TurnArtifact[], request: UserRequest): void {
  const requests = artifacts.filter((a) => a.kind === 'user-request');
  if (requests.length !== 1 || requests[0].id !== request.id ||
      (requests[0] as UserRequest).text !== request.text)
    throw Error('Turn must contain exactly the original immutable user request.');
  for (const artifact of artifacts) {
    if (artifact.provenance.requestId !== request.id)
      throw Error(`Artifact ${artifact.id} does not serve request ${request.id}.`);
    const role = toModelMessage(artifact).role;
    if (artifact.kind === 'user-request' ? role !== 'user' : role === 'user')
      throw Error(`Artifact ${artifact.kind} must not take provider role ${role}.`);
  }
}

/** Persistence/UI contract: only these kinds may be stored and rendered
 *  in the chat transcript. Internal instructions, specialist tasks and
 *  receipts live in traces/ledgers, never as chat bubbles. */
export function isRenderableArtifact(kind: TurnArtifactKind): boolean {
  return kind === 'user-request' || kind === 'assistant-result';
}
