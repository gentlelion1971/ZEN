// Unit tests for the Call-mode state machine (src/main/call-state.ts):
// one continuous voice conversation — listen, transcribe, answer, speak,
// listen again — with a waiting phase when a turn comes back empty and a
// clean end from any phase. A late async event must never resurrect a
// call that already ended.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IDLE_CALL_STATE,
  beginAnswering,
  beginListening,
  beginSpeaking,
  beginTranscribing,
  beginWaiting,
  callPhaseLabel,
  emptyCallState,
  endCall,
  isCallActive,
  startCall,
} from '../../dist/main/call-state.js';

test('call-state: a fresh call is idle and inactive', () => {
  const state = emptyCallState();
  assert.deepEqual(state, IDLE_CALL_STATE);
  assert.equal(isCallActive(state), false);
  assert.equal(callPhaseLabel(state.phase), 'Not in a call');
});

test('call-state: the full loop — listen, transcribe, answer, speak, listen again', () => {
  let state = emptyCallState();
  state = startCall(state, 1000);
  assert.equal(state.phase, 'listening');
  assert.equal(state.startedAt, 1000);
  assert.equal(isCallActive(state), true);
  state = beginTranscribing(state);
  assert.equal(state.phase, 'transcribing');
  state = beginAnswering(state);
  assert.equal(state.phase, 'answering');
  assert.equal(state.turns, 1);
  state = beginSpeaking(state);
  assert.equal(state.phase, 'speaking');
  state = beginListening(state);
  assert.equal(state.phase, 'listening');
  assert.equal(state.turns, 1);
  assert.equal(state.startedAt, 1000);
});

test('call-state: an empty transcription parks the call in waiting, not idle', () => {
  let state = startCall(emptyCallState(), 1000);
  state = beginTranscribing(state);
  state = beginWaiting(state, "I didn't catch that — tap the microphone to try again.");
  assert.equal(state.phase, 'waiting');
  assert.equal(isCallActive(state), true);
  assert.equal(state.notice, "I didn't catch that — tap the microphone to try again.");
  assert.equal(callPhaseLabel(state.phase), 'Tap the microphone to speak');
  // The user taps the microphone: back to listening, notice cleared.
  state = beginListening(state);
  assert.equal(state.phase, 'listening');
  assert.equal(state.notice, '');
});

test('call-state: ending works from every phase and is final', () => {
  for (const phase of ['listening', 'waiting', 'transcribing', 'answering', 'speaking']) {
    let state = startCall(emptyCallState(), 1000);
    if (phase === 'waiting') state = beginWaiting(state, 'n');
    if (phase === 'transcribing') state = beginTranscribing(state);
    if (phase === 'answering') state = beginAnswering(beginTranscribing(state));
    if (phase === 'speaking') state = beginSpeaking(beginAnswering(beginTranscribing(state)));
    assert.equal(state.phase, phase);
    state = endCall(state);
    assert.deepEqual(state, IDLE_CALL_STATE);
    assert.equal(isCallActive(state), false);
  }
});

test('call-state: transitions from the wrong phase are no-ops', () => {
  const idle = emptyCallState();
  assert.equal(beginTranscribing(idle), idle);
  assert.equal(beginAnswering(idle), idle);
  assert.equal(beginSpeaking(idle), idle);
  assert.equal(beginListening(idle), idle);
  assert.equal(beginWaiting(idle, 'x'), idle);
  assert.equal(endCall(idle), idle);
  // Speaking cannot start before the model answers.
  const listening = startCall(emptyCallState(), 1000);
  assert.equal(beginSpeaking(listening), listening);
  assert.equal(beginAnswering(listening), listening);
  // Listening cannot restart from transcribing (the recorder is busy).
  const transcribing = beginTranscribing(listening);
  assert.equal(beginListening(transcribing), transcribing);
  // Starting a call that is already open is a no-op.
  assert.equal(startCall(listening, 2000), listening);
});

test('call-state: a late event after the call ended cannot resurrect it', () => {
  let state = startCall(emptyCallState(), 1000);
  state = beginTranscribing(state);
  state = endCall(state);
  // The late transcription result arrives now.
  assert.equal(beginAnswering(state), state);
  assert.equal(beginWaiting(state, 'late'), state);
  assert.equal(beginListening(state), state);
  assert.equal(isCallActive(state), false);
});

test('call-state: phase labels are plain language', () => {
  assert.equal(callPhaseLabel('listening'), 'Listening…');
  assert.equal(callPhaseLabel('transcribing'), 'Transcribing…');
  assert.equal(callPhaseLabel('answering'), 'Answering…');
  assert.equal(callPhaseLabel('speaking'), 'Speaking…');
});
