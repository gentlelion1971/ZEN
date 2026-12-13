// Real lip-sync amplitude for the living avatar (v0.2.36): the mouth
// opens and closes with the TTS audio that is actually playing — never a
// fake timer. Wraps an <audio> element in an AnalyserNode and reports
// the smoothed mouth openness (avatar-state.ts) on every animation
// frame. The driver is DOM-only (AudioContext + requestAnimationFrame),
// so the unit tests cover the pure math in avatar-state.ts and the
// preview harness covers this driver end to end.
// All code, comments, log messages and docs in this project are English only.

import { mouthOpenFromRms, rmsFromTimeDomain } from './avatar-state';

/** Handle for a running amplitude driver. */
export interface SpeechAmplitudeHandle {
  stop(): void;
}

/** One shared AudioContext for every TTS chunk — creating one per
 *  sentence would stutter playback and leak contexts. */
let sharedCtx: AudioContext | null = null;

/**
 * Attach an amplitude driver to a playing <audio> element. Calls
 * `onLevel` with the mouth openness (0 closed … 1 wide open) while the
 * audio plays, and once more with 0 when stopped. Never throws: when
 * the Web Audio API is unavailable (or the element is already wired)
 * the returned handle is a no-op and the mouth simply stays closed.
 * The audio keeps playing through the analyser — the analyser is
 * connected to the destination, so wiring it never silences the voice.
 */
export function createSpeechAmplitude(
  audio: HTMLAudioElement,
  onLevel: (level: number) => void,
): SpeechAmplitudeHandle {
  const noop: SpeechAmplitudeHandle = { stop() {} };
  try {
    if (typeof AudioContext === 'undefined') return noop;
    if (!sharedCtx) sharedCtx = new AudioContext();
    void sharedCtx.resume().catch(() => undefined);
    const source = sharedCtx.createMediaElementSource(audio);
    const analyser = sharedCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(sharedCtx.destination);
    const data = new Uint8Array(analyser.fftSize);
    let stopped = false;
    let raf = 0;
    let prev = 0;
    const tick = () => {
      if (stopped) return;
      analyser.getByteTimeDomainData(data);
      prev = mouthOpenFromRms(rmsFromTimeDomain(data), prev);
      onLevel(prev);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return {
      stop() {
        if (stopped) return;
        stopped = true;
        cancelAnimationFrame(raf);
        try {
          source.disconnect();
        } catch {
          // Already disconnected.
        }
        try {
          analyser.disconnect();
        } catch {
          // Already disconnected.
        }
        onLevel(0);
      },
    };
  } catch {
    // createMediaElementSource throws when the element is already wired
    // (or the context cannot start) — lip-sync degrades to a closed
    // mouth, never to a broken turn.
    return noop;
  }
}
