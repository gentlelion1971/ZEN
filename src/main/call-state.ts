// Call-mode state machine (v0.2.20): the phases of one continuous voice
// conversation. Framework-free (no React, no Electron) so the unit tests
// can drive the exact loop, mirroring chat-stream-state.ts.
//
// Phases:
//   idle         — no call. The composer works as usual.
//   listening    — the microphone is live, recording one spoken turn.
//                  Stops by itself after a short silence following
//                  speech, after a long silence with no speech at all,
//                  after the hard cap, or when the user taps "Done
//                  speaking".
//   transcribing — the recording is with Whisper. The next step depends
//                  on the result: text -> answering, empty -> waiting.
//   answering    — the transcribed text was sent as a normal chat
//                  message and the model is streaming its reply.
//   speaking     — the reply is being read aloud. The microphone is OFF
//                  while speaking, so the speaker can never feed back
//                  into the next turn.
//   waiting      — the call is still open but nothing is recording: the
//                  last turn came back empty, or the answer could not be
//                  spoken. The user taps the microphone to speak again,
//                  or End to hang up.
//
// Every transition is a pure function, immutable and idempotent: a
// transition from the wrong phase is a no-op, so a late async event
// (a transcription landing after the call ended) can never resurrect a
// call or move it to a phase it should not be in. The renderer owns the
// hardware (microphone, recorder, audio) and only calls these to move
// the phase; ending the call is always `endCall`, from any phase.
// All code, comments, log messages and docs in this project are English only.

/** One phase of a voice call. */
export type CallPhase =
  | 'idle'
  | 'listening'
  | 'waiting'
  | 'transcribing'
  | 'answering'
  | 'speaking';

/** The state of one voice call. */
export interface CallState {
  /** Current phase. */
  phase: CallPhase;
  /** When the call started (ms since epoch), or null when idle. */
  startedAt: number | null;
  /** Spoken turns completed in this call. */
  turns: number;
  /** Plain-language note shown in the call panel (e.g. why the call is
   *  waiting, or that only the first part of an answer was read aloud).
   *  Empty when there is nothing to say. */
  notice: string;
}

/** No call in progress. */
export const IDLE_CALL_STATE: CallState = { phase: 'idle', startedAt: null, turns: 0, notice: '' };

export function emptyCallState(): CallState {
  return { ...IDLE_CALL_STATE };
}

/** True while a call is open, in any phase. */
export function isCallActive(state: CallState): boolean {
  return state.phase !== 'idle';
}

/** Plain-language label for the call panel, one per phase. */
export function callPhaseLabel(phase: CallPhase): string {
  switch (phase) {
    case 'idle':
      return 'Not in a call';
    case 'listening':
      return 'Listening…';
    case 'waiting':
      return 'Tap the microphone to speak';
    case 'transcribing':
      return 'Transcribing…';
    case 'answering':
      return 'Answering…';
    case 'speaking':
      return 'Speaking…';
  }
}

function withPhase(state: CallState, phase: CallPhase, extra: Partial<CallState> = {}): CallState {
  if (state.phase === phase && Object.keys(extra).length === 0) return state;
  return { ...state, phase, ...extra };
}

/** Start a call: idle -> listening. Starting a call that is already
 *  open is a no-op. */
export function startCall(state: CallState, now: number): CallState {
  if (state.phase !== 'idle') return state;
  return { phase: 'listening', startedAt: now, turns: 0, notice: '' };
}

/** Begin (or resume) listening for one spoken turn. Only from speaking
 *  (the reply finished) or waiting (the user tapped the microphone). */
export function beginListening(state: CallState): CallState {
  if (state.phase !== 'speaking' && state.phase !== 'waiting') return state;
  return withPhase(state, 'listening', { notice: '' });
}

/** The call is open but nothing is recording — the last turn came back
 *  empty, nothing was heard, or the answer could not be spoken. Only
 *  from listening or transcribing; the notice says why, in plain words. */
export function beginWaiting(state: CallState, notice: string): CallState {
  if (state.phase !== 'listening' && state.phase !== 'transcribing' && state.phase !== 'answering') {
    return state;
  }
  return withPhase(state, 'waiting', { notice });
}

/** The recording stopped and is with Whisper now. Only from listening. */
export function beginTranscribing(state: CallState): CallState {
  if (state.phase !== 'listening') return state;
  return withPhase(state, 'transcribing', { notice: '' });
}

/** The transcription was sent as a chat message and the model is
 *  answering. Only from transcribing. Counts the spoken turn. */
export function beginAnswering(state: CallState): CallState {
  if (state.phase !== 'transcribing') return state;
  return withPhase(state, 'answering', { turns: state.turns + 1, notice: '' });
}

/** The model's reply is being read aloud. Only from answering. */
export function beginSpeaking(state: CallState): CallState {
  if (state.phase !== 'answering') return state;
  return withPhase(state, 'speaking', { notice: '' });
}

/** End the call from any phase. Always returns the idle state. */
export function endCall(state: CallState): CallState {
  if (state.phase === 'idle') return state;
  return { ...IDLE_CALL_STATE };
}
