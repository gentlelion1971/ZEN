# Typed message/task model

Owner design directive (2026-12-18): fix the family, not the instance.
A demo request appeared replaced by assistant specialist narration in a
user bubble. The root-cause class was one untyped `{role, content}` bag
in which user requests, internal instructions, specialist tasks, tool
receipts and assistant narration were interchangeable.

## Types (`src/main/typed-messages.ts`)

| Artifact | Produced by | Provider role | Persisted/rendered |
|---|---|---|---|
| `UserRequest` | user only, immutable, frozen | `user` | yes, user bubble |
| `InternalInstruction` | host (anchor, reminder, correction) | `system` | never |
| `SpecialistTaskArtifact` | model delegation, host-validated | `system` | never (trace only) |
| `ToolReceipt` | host, from real tool outcome | `tool` | never (ledger/trace) |
| `AssistantResult` | model | `assistant` | yes, ZEN bubble |

Every artifact carries provenance: the immutable original `requestId`,
`createdBy`, and optional parent lineage. The request id threads
through the PM puzzle board (`PuzzleBoard.requestId`), demo execution
and specialist delegation, so alignment is always checked against the
request the user actually made.

## Invariants

- Exactly one `UserRequest` per turn; its text never changes.
- Only `UserRequest` maps to the provider `user` role in the main
  agent loop (`toModelMessage` is the single mapping point).
- Every artifact serves the original request id
  (`assertTurnInvariants`, checked before delivery).
- Persistence stores only renderable kinds (`user-request`,
  `assistant-result`) with `kind` + `request_id` columns; internal
  artifacts are rejected by `addMessage`, and a SQLite trigger makes
  stored id/chat/role/content/kind/request_id immutable (attachment
  metadata may still update).
- UI renders a user bubble only for `kind: 'user-request'` (legacy
  rows derive kind from role at read time).

## Audit of similar leaks (2026-12-18)

- Main loop: reminders/specialist prompts were already system-role;
  now they are typed `InternalInstruction`/`SpecialistTaskArtifact`
  with provenance and an original-request anchor each step.
- Isolated internal model calls (semantic planner, result validator,
  translation chunks, vision, skills, fast-response, local-turn,
  specialist proposal, memory extraction, document blocks, email
  triage, GUI grounding) pass payloads as provider `user` messages.
  These are single-purpose calls whose output is parsed/validated and
  never persisted or rendered as chat; they do not enter the turn
  artifact stream. New internal calls should prefer system-role
  instructions plus a clearly delimited data payload.
- Follow-up payloads (`followUpPayload`) embed history + request in
  one provider user message for the model; the stored user row and
  the anchor keep the verbatim original request authoritative.
- Renderer: optimistic user message is typed `user-request` at send;
  Edit/reuse only copies user-request text into the draft; streaming
  narration renders only in the assistant block.
- Channels (remote/WeChat/phone) submit through the same
  `commitSubmission` path, so they create real `UserRequest` rows with
  the same immutability.
