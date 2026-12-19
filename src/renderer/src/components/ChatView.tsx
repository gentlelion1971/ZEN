import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessage, MessageAttachment } from '../../../preload/preload.js';
import MessageContent from './MessageContent';
import MessageAttachments from './MessageAttachments';
import UserMessageContent from './UserMessageContent';
import { splitMessageContext } from './message-context';
import type { AvatarActivity } from './Avatar';
import { AVATAR_GREETING_MS, deriveAvatarActivity } from './avatar-state';
import { createSpeechAmplitude, type SpeechAmplitudeHandle } from './speech-amplitude';
import {
  appendChatThinking,
  appendChatToken,
  chatStreamEntry,
  emptyChatStreamState,
  finishChatTurn,
  isChatRunning,
  startChatTurn,
  stopChatTurn,
  type ChatStreamState,
} from '../../../main/chat-stream-state.js';
import {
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
  type CallState,
} from '../../../main/call-state.js';
import { cleanSpeechText, prepareSpeechText } from '../../../main/call-speech.js';
import {
  LiveDictation,
  resolveSpeechVoice,
  splitCompleteSentences,
  splitSpeechSentences,
} from '../../../main/speech-stream.js';
import {
  COMPOSER_MENU_ITEMS,
  type ComposerMenuAction,
} from '../../../main/composer-menu.js';
import OutlinePanel from './OutlinePanel';
import TracePanel from './TracePanel';
import { buildOutline, type OutlineTurn, type TurnTrace } from '../../../main/chat-trace.js';
import { deriveTaskState, TASK_STATE_LABELS, type TaskState } from '../../../main/task-state.js';

interface Props {
  chatId: string | null;
  projectId: string | null;
  onChatCreated: (chatId: string, projectId: string | null) => void;
  /** Open another view (the "+" menu's Email / Calendar items). */
  onNavigate?: (view: 'email' | 'calendar') => void;
  /** Report the assistant's activity so the sidebar avatar can animate:
   *  speaking while TTS / a call answer plays, listening while the mic
   *  is live, idle otherwise (v0.2.23). v0.2.36 also reports thinking
   *  (a turn is running), working (tools / downloads are active) and a
   *  greeting smile after a successful turn. */
  onAvatarActivity?: (activity: AvatarActivity) => void;
  /** Shared mouth level (0 closed … 1 wide open), written by the speech
   *  amplitude driver from the real TTS audio — a ref, so lip-sync
   *  never re-renders (v0.2.36). */
  mouthLevelRef?: { current: number };
  /** Thinking on/off (v0.2.24): the same persisted setting as the
   *  Settings switch — the composer toggle and the switch always show
   *  the same state. Default off. */
  thinkingEnabled?: boolean;
  onThinkingChanged?: (value: boolean) => void;
}

interface UploadedFile {
  filename: string;
  text: string;
  truncated: boolean;
  method: string;
  /** The file itself, sent with the next message (original + thumbnail). */
  attachment: PendingAttachment | null;
}

/** A file about to be sent with a message: the ORIGINAL bytes plus, for
 *  images, a small derived thumbnail. The bubble shows the thumbnail;
 *  clicking opens the original. */
interface PendingAttachment {
  draftId?: string;
  filename: string;
  mimeType: string;
  /** Original file bytes. */
  base64: string;
  /** Derived thumbnail bytes (images only). */
  thumbnailBase64?: string;
  /** Data URL of the original (optimistic render). */
  dataUrl: string;
  /** Data URL of the thumbnail (optimistic render). */
  thumbnailDataUrl?: string;
}

/** Longest side, in pixels, of the derived thumbnail. Must match
 *  CHAT_ATTACHMENT_THUMBNAIL_PX in src/main/chat-attachments.ts. */
const ATTACHMENT_THUMBNAIL_PX = 480;

const UPLOAD_ACCEPT = '.pdf,.doc,.docx,.txt,.md,.csv,.xls,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.bmp,.json,.xml,.yaml,.yml,.java,.py,.js,.ts,.cpp,.c,.h,.log,.sql';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** Call mode (v0.2.20) — silence detection and caps for one spoken turn.
 *  The loop is hands-free but forgiving: speech arms the silence timer,
 *  1.5 s of silence after speech ends the turn; 20 s with no speech at
 *  all ends it as "didn't hear anything"; 2 minutes is the hard cap so
 *  a stuck recorder can never run forever. The user can always end the
 *  turn early with the "Done speaking" button, and end the whole call
 *  at any time. RMS is measured on 8-bit time-domain samples (0..1). */
const CALL_SILENCE_MS = 1500;
const CALL_NO_SPEECH_TIMEOUT_MS = 20000;
const CALL_MAX_UTTERANCE_MS = 120000;
const CALL_RMS_THRESHOLD = 0.02;
const CALL_ANALYSER_POLL_MS = 200;
/** Longest spoken answer, in characters (see call-speech.ts). */
const CALL_SPEECH_MAX_CHARS = 500;
/** A valid but empty WAV (44-byte header, zero data frames), played once
 *  on call start to unlock audio playback: the first spoken answer can
 *  arrive minutes after the tap that started the call, and a play()
 *  that far from any user gesture may otherwise be refused. */
const SILENT_WAV_DATA_URL =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

export default function ChatView({ chatId, projectId, onChatCreated, onNavigate, onAvatarActivity, mouthLevelRef, thinkingEnabled = false, onThinkingChanged }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  /** Per-chat answering state (see chat-stream-state.ts): whether a turn
   *  is running, the half-finished streamed answer and the streamed
   *  thinking text — one entry per chat id. The three consts below are
   *  the VIEWED chat's entry only, so switching chats shows the new
   *  chat's own state and never another chat's partial output, and a
   *  turn that finishes in a background chat can never lock this one. */
  const [browser,setBrowser]=useState<Awaited<ReturnType<typeof window.agent.chats.browserState>>>(null);
  useEffect(()=>{
    setBrowser(null);
    if(!chatId)return;
    let current=true;
    const off=window.agent.chats.onBrowserState((chat,state)=>{
      if(chat===chatId){current=false;setBrowser(state);}
    });
    void window.agent.chats.browserState(chatId).then(state=>{if(current)setBrowser(state);});
    return ()=>{current=false;off();};
  },[chatId]);
  const controlBrowser=(command:string)=>{
    if(chatId&&browser)void window.agent.chats.browserControl(chatId,browser.id,command);
  };
  const [streamState, setStreamState] = useState<ChatStreamState>(() => emptyChatStreamState());
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  /** Mirror of streamState for the once-registered agent event handlers
   *  (onDone needs the finished turn's streamed text to decide on the
   *  greeting smile — the same ref-mirror pattern as chatIdRef). */
  const streamStateRef = useRef(streamState);
  streamStateRef.current = streamState;
  const view = chatStreamEntry(streamState, chatId);
  const [task,setTask]=useState<{chat:string;position:number|null;id?:string}|null>(null);
  useEffect(()=>{
    if(!chatId)return;
    let initial=true;
    const off=window.agent.chats.onPosition((chat,position,id)=>{
      if(chat===chatId){initial=false;setTask({chat,position,id});}
    });
    void window.agent.chats.position(chatId).then(({position,id})=>{
      if(initial)setTask({chat:chatId,position,id});
    }).catch(()=>undefined);
    return ()=>{initial=false;off();};
  },[chatId]);
  const position=task?.chat===chatId?task?.position:null;
  const busy = view.running||position!=null;
  const streaming = view.streamed;
  const thinkingText = view.thinking;
  const [recording, setRecording] = useState(false);
  /** Voice failures used to fail silently (empty catch blocks), so "Read
   *  aloud" and voice input looked like they did nothing. Show the real
   *  error here instead. */
  const [voiceError, setVoiceError] = useState('');
  const [voiceSetupOffered,setVoiceSetupOffered]=useState(false);
  const [voiceSetupBusy,setVoiceSetupBusy]=useState(false);
  /** General notice for upload/camera errors. */
  const [notice, setNotice] = useState('');
  /** Id of the message whose Copy button just showed "Copied". */
  const [copiedId, setCopiedId] = useState('');
  /** Uploaded file waiting to be sent with the next message. */
  const [uploads, setUploads] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadLock = useRef(false);
  const [skillsOpen,setSkillsOpen]=useState(false);
  const [skills,setSkills]=useState<import('../../../preload/preload.js').PersonalSkill[]>([]);
  const [skillDraft,setSkillDraft]=useState<import('../../../preload/preload.js').PersonalSkill|null>(null);
  const [skillBusy,setSkillBusy]=useState(false);
  const [skillError,setSkillError]=useState('');
  const openSkills=async()=>{setSkillsOpen(true);setSkillError('');try{setSkills(await window.agent.skills.list());}catch(e){setSkillError(String(e));}};

  const [cameraOpen, setCameraOpen] = useState(false);
  /** Background download of the camera's vision model (started at app
   *  startup). Shown in the camera modal and as a slim line above the
   *  composer while it runs, so the user can see it moving. */
  const [visionStatus, setVisionStatus] = useState<{
    model: string;
    installed: boolean;
    download: { state: string; progress: number | null; message: string };
  } | null>(null);
  /** Background Playwright browser download (v0.2.21): only ever
   *  downloading when no browser was found on the machine at all. */
  const [browserStatus, setBrowserStatus] = useState<{
    state: string;
    progress: number | null;
    message: string;
  } | null>(null);
  /** Picture-engine setup (v0.2.27): the ~6.5 GB engine + model
   *  download runs in the background from first launch, so the chat
   *  shows a slim progress line above the composer while it runs —
   *  the first "draw…" request must never fail silently with no
   *  sign a download is in progress. */
  const [imageSetup, setImageSetup] = useState<{
    state: string;
    detail: string;
    progress: number | null;
  } | null>(null);
  /** Shown when the background download finishes while the user is here. */
  const [cameraReadyNote, setCameraReadyNote] = useState('');
  /** "Read aloud" is playing right now (v0.2.23: drives the avatar's
   *  speaking animation; call-mode speaking is tracked by call.phase). */
  const [speakingNow, setSpeakingNow] = useState(false);
  /** Greeting smile window (v0.2.36): a turn that finished well makes
   *  the avatar smile briefly. Set in onDone, cleared by timer. */
  const [greeting, setGreeting] = useState(false);
  const greetingTimerRef = useRef<number | null>(null);
  /** Lip-sync amplitude driver for the current TTS chunk (v0.2.36):
   *  started in playSpeechAudio, stopped when the chunk ends or the
   *  queue is cancelled. */
  const amplitudeDriverRef = useRef<SpeechAmplitudeHandle | null>(null);
  /** Q&A outline + activity trace panel (v0.2.24). `traces` holds the
   *  persisted per-turn traces for the viewed chat; `selectedTurnId`
   *  is the turn the panel shows (null = follow the latest turn, which
   *  is the running one during a live turn). Panel visibility persists
   *  in settings; the outline also opens on its own the first time a
   *  long chat (3+ turns) is opened. */
  const [traces, setTraces] = useState<TurnTrace[]>([]);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [highlightTurnId, setHighlightTurnId] = useState<string | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRafRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** Stick-to-bottom (owner report 2026-12-17): selecting a chat and
   *  sending a request always land on the last message, and streaming
   *  keeps the view pinned - until the user scrolls up to read history,
   *  which unpins and shows a jump-to-bottom button instead of yanking
   *  the view back down. */
  const stickToBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const scrollMessagesToBottom = (smooth = false) => {
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    requestAnimationFrame(() => {
      const list = listRef.current;
      if (list) list.scrollTo({ top: list.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    });
  };
  const mediaRef = useRef<MediaRecorder | null>(null);
  /** Live mic dictation (v0.2.30): the in-progress recording's
   *  dictation state, so interim transcriptions stream words into the
   *  composer while the microphone is still on. The generation retires
   *  a late interim/final result from an earlier recording. */
  const dictationRef = useRef<LiveDictation | null>(null);
  const dictationGenRef = useRef(0);
  const dictationSeqRef = useRef(0);
  const dictationBusyRef = useRef(false);
  /** Composer text after the last dictation update: an interim round
   *  only overwrites the composer when the user has not typed over it
   *  since — typing during a recording is never clobbered. */
  const lastDictationTextRef = useRef('');
  /** Streaming speech queue (v0.2.30): cleaned sentences waiting to be
   *  synthesized and played, in order, so the voice starts with the
   *  first sentence while the answer is still streaming. `speechGenRef`
   *  is bumped whenever playback must stop at once (End call, Stop,
   *  a new Read aloud); a late audio event from a retired generation
   *  can never restart playback. */
  const speechQueueRef = useRef<Array<{ text: string; voice: string }>>([]);
  const speechPlayingRef = useRef(false);
  const speechGenRef = useRef(0);
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechChunkResolveRef = useRef<((ok: boolean) => void) | null>(null);
  const speechDrainedRef = useRef<(() => void) | null>(null);
  /** The saved Settings voice ('tts_voice'): the fallback for spoken
   *  text whose language cannot be told. Loaded on mount and refreshed
   *  whenever a call starts — the per-chunk voice is otherwise picked
   *  from the text itself (see speech-stream.ts). */
  const storedVoiceRef = useRef('zh_CN-huayan-medium');
  /** Call-mode streaming speech (v0.2.30): how many complete sentences
   *  of the running answer have been spoken already, and how many
   *  characters of the turn's spoken budget are used. The 500-character
   *  cap is per TURN (see BUILD_STATUS.md v0.2.30), not per chunk. */
  const callSpeechRef = useRef({ spokenSentences: 0, spokenChars: 0, truncated: false });
  /** Set when the user hits Stop mid-answer during a call: no more
   *  sentences are enqueued for that turn, and the queue is cleared. */
  const callSpeechStoppedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** The "+" menu in the composer (Add photos & files, Camera, Web
   *  search, Email, Calendar) — see composer-menu.ts. */
  const [menuOpen, setMenuOpen] = useState(false);
  /** Call mode (v0.2.20): a continuous voice conversation. The phase
   *  machine lives in call-state.ts (pure, unit-tested); this component
   *  owns the hardware — microphone, recorder, analyser, audio — and
   *  drives the loop: listen -> transcribe -> send -> speak -> listen.
   *  `callRef` mirrors the state for async continuations, and
   *  `callGenRef` is bumped on every End so a late transcription or
   *  audio event from a finished call can never restart it. */
  const [call, setCallState] = useState<CallState>(() => emptyCallState());
  const callRef = useRef(call);
  callRef.current = call;
  /** Elapsed call time, in seconds, for the call panel. */
  const [callElapsed, setCallElapsed] = useState(0);
  const callGenRef = useRef(0);
  const callStreamRef = useRef<MediaStream | null>(null);
  const callRecorderRef = useRef<MediaRecorder | null>(null);
  const callAudioRef = useRef<HTMLAudioElement | null>(null);
  const callAudioCtxRef = useRef<AudioContext | null>(null);
  const callPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Id of the last assistant message already spoken in this call, so
   *  the answering effect never reads the same answer twice. */
  const spokenMessageIdRef = useRef('');
  /** Set when the user hits Stop mid-answer during a call: the partial
   *  answer is kept as a message (v0.2.19 Stop behaviour), but it is
   *  NOT read aloud — Stop means "no more output". */
  const skipSpeakOnceRef = useRef(false);
  /** Set by the "Done speaking" button: the user says they spoke, so
   *  the turn is transcribed even when the analyser heard nothing
   *  (quiet speech, or an analyser that never ran). Only the AUTOMATIC
   *  no-speech timeout skips the Whisper round-trip. */
  const manualStopRef = useRef(false);
  /** "Done speaking" tapped while the recorder was still being set up
   *  (getUserMedia pending): no recorder exists yet to stop, so the tap
   *  is remembered and the turn ends as soon as the recorder starts
   *  (v0.2.30) — without it the tap is swallowed and the call sits in
   *  Listening until the 20 s no-speech timeout. Set only by the
   *  button, consumed only by startListening, cleared when the call
   *  ends, so it can never leak into the next turn. */
  const callStopPendingRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => window.agent.settings.onChanged?.(() => {
    void window.agent.settings.get('tts_voice','zh_CN-huayan-medium').then(v=>{ if(v) storedVoiceRef.current=v; });
  }), []);

  useEffect(() => {
    // The saved read-aloud voice: the fallback for spoken text whose
    // language cannot be told (v0.2.30 auto-switches by reply language).
    window.agent.settings
      .get('tts_voice', 'zh_CN-huayan-medium')
      .then((v) => {
        if (typeof v === 'string' && v) storedVoiceRef.current = v;
      })
      .catch(() => undefined);
    // The camera model downloads in the background at app startup. Track
    // it so the camera modal can show progress, and so the user gets told
    // when it becomes ready instead of hitting a download error.
    window.agent.vision.status().then((s) => { if (s) setVisionStatus(s); }).catch(() => undefined);
    const offVision = window.agent.vision.onDownloadStatus((s) => {
      setVisionStatus((prev) => {
        if (
          s.state === 'ready' && prev && !prev.installed &&
          (prev.download.state === 'downloading' || prev.download.state === 'waiting-retry' || prev.download.state === 'failed')
        ) {
          setCameraReadyNote('Camera is ready — the camera model finished downloading in the background. You can take a photo now.');
        }
        return { model: s.model, installed: s.state === 'ready', download: s };
      });
    });
    // The web browser downloads in the background only when no browser
    // was found on the machine at all (v0.2.21). Track it so the chat
    // shows plain-language progress above the composer instead of a
    // raw error when a web lookup runs mid-download.
    window.agent.browser.status().then((s) => { if (s) setBrowserStatus(s.download); }).catch(() => undefined);
    const offBrowser = window.agent.browser.onDownloadStatus((s) => {
      setBrowserStatus(s);
    });
    // The picture engine downloads in the background from first launch
    // (v0.2.27) — same slim line above the composer, so the user sees
    // it moving instead of a silent first "draw…" failure.
    window.agent.setup.imageStatus().then((s) => {
      const st = s as { state?: string; detail?: string; progress?: number | null };
      if (st && (st.state === 'setting-up' || st.state === 'downloading' || st.state === 'waiting-retry' || st.state === 'failed')) {
        setImageSetup({ state: st.state, detail: st.detail ?? '', progress: typeof st.progress === 'number' ? st.progress : null });
      }
    }).catch(() => undefined);
    const offImageSetup = window.agent.setup.onProgress((p) => {
      const prog = p as { stage?: string; state?: string; detail?: string; progress?: number | null };
      if (prog.stage !== 'image') return;
      const state = prog.state ?? 'downloading';
      if (state === 'ready' || state === 'idle') { setImageSetup(null); return; }
      setImageSetup({ state, detail: prog.detail ?? '', progress: typeof prog.progress === 'number' ? prog.progress : null });
    });
    return () => {
      offVision();
      offBrowser();
      offImageSetup();
    };
  }, []);

  useEffect(() => {
    // Switching chats only reloads the new chat's saved messages. The
    // answering state is per chat (streamState), so nothing is cleared
    // here: a turn streaming in the old chat keeps its buffer, and the
    // new chat shows its own (empty) state.
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    if (!chatId) { setMessages([]); setTraces([]); setSelectedTurnId(null); return; }
    window.agent.chats.messages(chatId).then((msgs) => {
      // v0.2.32: a null list is an empty list — never let it reach the
      // render, where messages are mapped over.
      if(chatIdRef.current!==chatId)return;
      setMessages(Array.isArray(msgs) ? msgs : []);
      // First visit to a long chat: open the outline so the navigation
      // is visible. A saved preference always wins over this default.
      window.agent.settings.get('outline-open', '').then((pref) => {
        if (pref === 'true') setOutlineOpen(true);
        else if (pref === 'false') setOutlineOpen(false);
        else if (buildOutline(msgs).length >= 3) setOutlineOpen(true);
      }).catch(() => undefined);
    }).catch(() => undefined);
    // Persisted per-turn traces for this chat (v0.2.24) — past turns
    // survive a chat switch and an app restart.
    window.agent.trace.list(chatId).then((v) => {if(chatIdRef.current===chatId)setTraces(Array.isArray(v) ? v : []);}).catch(() => undefined);
    window.agent.settings.get('trace-open', '').then((pref) => {
      if (pref === 'true') setTraceOpen(true);
      else if (pref === 'false') setTraceOpen(false);
    }).catch(() => undefined);
    setSelectedTurnId(null);
  }, [chatId]);

  useEffect(() => {
    // Live trace updates (v0.2.24): the main process pushes each turn's
    // trace as it runs (thinking, tools, files) and once more when it
    // finishes. Subscribed once, not per chat — every event carries its
    // chat id, like the agent events below.
    const offTrace = window.agent.trace.onUpdated((trace) => {
      if (trace.chatId !== chatIdRef.current) return;
      setTraces((prev) => {
        const idx = prev.findIndex((t) => t.turnId === trace.turnId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = trace;
          return next;
        }
        return [...prev, trace];
      });
    });
    return () => { offTrace(); };
  }, []);

  useEffect(() => {
    // Subscribed once, not per chat: every event carries its chat id,
    // and the per-chat state routes it to that chat's entry. Filtering
    // by the currently viewed chatId here (as v0.2.16 did) is exactly
    // what let a background chat's `agent:done` get lost and the UI
    // lock up. View-dependent work (reloading the message list,
    // showing an error bubble) still only happens for the chat the
    // user is looking at, via chatIdRef.
    const offToken = window.agent.agent.onToken((id, token) => {
      setStreamState((prev) => appendChatToken(prev, id, token));
    });
    const offThinking = window.agent.agent.onThinking((id, token) => {
      setStreamState((prev) => appendChatThinking(prev, id, token));
    });
    const offDone = window.agent.agent.onDone((id) => {
      // The message list reloads FIRST, then the streaming buffers clear:
      // Stop keeps the partial text on screen (v0.2.19), and the main
      // process saved that partial as the assistant's message when the
      // turn aborted — so the text swaps from the streaming block to the
      // saved message with no flicker and is shown exactly once. If the
      // reload fails, the buffers still clear so the UI never sticks.
      if (id === chatIdRef.current) {
        // Greeting smile (v0.2.36): the turn finished well — it was
        // running and produced real streamed text — so the avatar
        // smiles briefly. A turn that was stopped (Stop clears running
        // before agent:done) or produced nothing gets no smile.
        const entry = chatStreamEntry(streamStateRef.current, id);
        if (entry.running && entry.streamed.trim().length > 0) {
          if (greetingTimerRef.current !== null) window.clearTimeout(greetingTimerRef.current);
          setGreeting(true);
          greetingTimerRef.current = window.setTimeout(() => setGreeting(false), AVATAR_GREETING_MS);
        }
        // The finished turn's persisted trace (v0.2.24) — the live push
        // already carried it, but the reload covers a turn that finished
        // while this chat was in the background.
        window.agent.trace.list(id).then((v) => {if(chatIdRef.current===id)setTraces(Array.isArray(v) ? v : []);}).catch(() => undefined);
        window.agent.chats.messages(id).then(
          (msgs) => {
            if(chatIdRef.current===id)setMessages(Array.isArray(msgs) ? msgs : []);
            setStreamState((prev) => finishChatTurn(prev, id));
          },
          () => setStreamState((prev) => finishChatTurn(prev, id)),
        ).catch(() => setStreamState((prev) => finishChatTurn(prev, id)));
      } else {
        setStreamState((prev) => finishChatTurn(prev, id));
      }
    });
    const offError = window.agent.agent.onError((id, error) => {
      setStreamState((prev) => finishChatTurn(prev, id));
      if (id === chatIdRef.current) {
        setMessages((m) => [...m, { id: `err-${Date.now()}`, chatId: id, role: 'assistant', content: `Error: ${error}`, createdAt: new Date().toISOString() }]);
      }
    });
    return () => { offToken(); offThinking(); offDone(); offError(); };
  }, []);

  useEffect(() => {
    // Stick to the bottom on chat select (messages load), on send (the
    // optimistic user message) and while streaming - but only while
    // pinned. Scrolling up to read history unpins (handleMessagesScroll)
    // and a reload/stream must not yank the view away from an old Q&A.
    if (!stickToBottomRef.current) return;
    const pin = () => {
      const list = listRef.current;
      if (list && stickToBottomRef.current) list.scrollTo({ top: list.scrollHeight });
    };
    const raf = requestAnimationFrame(pin);
    // Charts/images can grow the list after first paint; settle once more.
    const settle = window.setTimeout(pin, 300);
    return () => { cancelAnimationFrame(raf); window.clearTimeout(settle); };
  }, [chatId, messages, streaming, thinkingText]);

  useEffect(() => {
    // Elapsed call time for the panel, ticking once a second.
    if (!isCallActive(call)) {
      setCallElapsed(0);
      return;
    }
    const startedAt = call.startedAt ?? Date.now();
    const tick = () => setCallElapsed(Math.floor((Date.now() - startedAt) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [call.phase, call.startedAt]);

  const prevChatIdRef = useRef(chatId);
  useEffect(() => {
    // Calls belong to the chat they started in: switching chats ends
    // the call (the recorder, the speaker and any in-flight turn stop,
    // the history stays intact). The first render does not end anything.
    if (prevChatIdRef.current !== null && chatId !== prevChatIdRef.current && isCallActive(callRef.current)) {
      endCallNow();
    }
    prevChatIdRef.current = chatId;
  }, [chatId]);

  useEffect(() => {
    // Call loop driver: when a call turn finishes (busy flips false
    // while the phase is 'answering'), the message list already reloaded
    // with the final answer — read it aloud, then listen again. The
    // last-message check also covers the failure case: when the turn
    // ended in an error bubble (id "err-..."), there is no answer to
    // speak, so the call waits for the user instead of reading an error.
    if (call.phase !== 'answering' || busy) return;
    if (skipSpeakOnceRef.current) {
      skipSpeakOnceRef.current = false;
      setCallState((prev) => beginWaiting(prev, 'Stopped — tap the microphone to continue, or End the call to type instead.'));
      return;
    }
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant' || last.id.startsWith('err-')) {
      setCallState((prev) => beginWaiting(prev, "The answer didn't come through — tap the microphone to try again, or End the call to type instead."));
      return;
    }
    if (last.id === spokenMessageIdRef.current) return;
    spokenMessageIdRef.current = last.id;
    finishCallSpeech(last.content);
  }, [busy, call.phase, messages]);

  useEffect(() => {
    // Call-mode streaming speech (v0.2.30): while the model streams its
    // answer, each completed sentence is spoken as soon as it arrives —
    // the voice starts with the first sentence instead of waiting for
    // the whole reply. The phase stays 'answering' while streaming; the
    // turn's remainder is flushed when the turn finishes (driver effect
    // above). Sentences are counted, not offset-tracked, so a cleaning
    // difference between the partial and final text cannot repeat or
    // skip a sentence.
    if (call.phase !== 'answering' || !busy || !streaming) return;
    if (callSpeechStoppedRef.current) return;
    const { complete } = splitCompleteSentences(cleanSpeechText(streaming));
    const state = callSpeechRef.current;
    const fresh = complete.slice(state.spokenSentences);
    for (const sentence of fresh) {
      if (!enqueueCallSentence(sentence)) break;
    }
    if (speechQueueRef.current.length > 0) void playSpeechQueue();
  }, [streaming, busy, call.phase]);

  useEffect(() => {
    // Unmount: a call must never outlive this view — release the
    // microphone and the speaker, and retire the generation so any late
    // async continuation bails out.
    return () => {
      callGenRef.current += 1;
      stopCallAudio();
      stopCallRecorder();
    };
  }, []);

  useEffect(() => {
    if (cameraOpen && videoRef.current && cameraStreamRef.current) {
      videoRef.current.srcObject = cameraStreamRef.current;
    }
  }, [cameraOpen]);

  // Avatar activity (v0.2.23, states extended v0.2.36): the sidebar
  // avatar animates to show what the assistant is doing — speaking
  // while a call answer or "Read aloud" plays, listening while a
  // microphone is live, thinking while a turn is running, working
  // while tools run or a download is in progress, greeting after a
  // turn finishes well, idle otherwise. Reported up to App, which
  // owns the avatar; the priority order lives in deriveAvatarActivity.
  useEffect(() => {
    if (!onAvatarActivity) return;
    // The latest trace of the viewed chat: its tools and downloads say
    // whether the running turn is doing visible work (v0.2.36). Older
    // persisted traces have no models array — irrelevant here.
    const latest = traces.length > 0 ? traces[traces.length - 1] : null;
    const running = isChatRunning(streamState, chatId);
    const toolsActive =
      (latest?.tools.length ?? 0) > 0 ||
      (latest?.downloads.some((d) => d.state === 'started' || d.state === 'downloading') ?? false);
    onAvatarActivity(deriveAvatarActivity({
      speaking: call.phase === 'speaking' || speakingNow,
      listening: call.phase === 'listening' || recording,
      // Working while tools run or a download is in progress, before
      // the answer starts streaming — then it is thinking instead.
      working: running && toolsActive && view.streamed.trim().length === 0,
      thinking: running,
      greeting,
    }));
  }, [call.phase, recording, speakingNow, streamState, chatId, traces, greeting, onAvatarActivity]);

  const stop = async () => {
    if (!chatId) return;
    // During a call, Stop also means "no more output": the partial
    // answer is still kept as a message (v0.2.19), but the call loop
    // must not read it aloud after the abort — stop the speech queue
    // and mark the turn stopped so no more sentences are enqueued.
    if (isCallActive(callRef.current)) {
      skipSpeakOnceRef.current = true;
      callSpeechStoppedRef.current = true;
      stopCallAudio();
    }
    // Unlock the viewed chat FIRST, then ask the main process to abort:
    // the main process has no abort controller for a chat with no running
    // turn, so waiting for an `agent:done` that never comes would leave
    // the UI locked forever (v0.2.16). Stop only halts generation — it
    // keeps the partial answer on screen (v0.2.19): `stopChatTurn` sets
    // running=false but keeps the streamed text, and the following
    // `agent:done` clears it once the message list reloads with the
    // partial the main process saved on abort.
    setStreamState((prev) => stopChatTurn(prev, chatId));
    try {
      await window.agent.chats.stop(chatId);
    } catch {
      // Already cleared above; nothing more to do.
    }
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API needs a secure context; fall back to a hidden textarea.
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); } catch { /* Still failed; leave the button as-is. */ }
      document.body.removeChild(area);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? '' : cur)), 1500);
  };

  /** One "+" menu item was picked: wire it to the existing function
   *  behind it (see composer-menu.ts — no dead entries). Upload opens
   *  the file picker, Camera opens the camera-photo flow, Web search
   *  primes the composer and sending runs the agent's web_search tool,
   *  Email / Calendar open those views. */
  const runMenuAction = (action: ComposerMenuAction) => {
    setMenuOpen(false);
    if (action === 'upload') {
      fileInputRef.current?.click();
      return;
    }
    if (action === 'camera') {
      void openCamera();
      return;
    }
    if (action === 'web-search') {
      setInput((cur) => (cur.trim() ? cur : 'Search the web for: '));
      window.setTimeout(() => {
        const ta = inputRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      }, 0);
      return;
    }
    if (action === 'image') {
      setInput((cur) => (cur.trim() ? cur : 'Draw a picture of '));
      window.setTimeout(() => {
        const ta = inputRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
      }, 0);
      return;
    }
    if (action === 'email') {
      onNavigate?.('email');
      return;
    }
    if (action === 'calendar') {
      onNavigate?.('calendar');
    }
  };

  /** Q&A outline for the viewed chat (v0.2.24), rebuilt on every render
   *  from the message list so new turns appear as they are sent. */
  const outline = buildOutline(messages);
  /** Message id -> turn id, so the outline click can highlight both the
   *  question and its answer. */
  const turnOfMessage = new Map<string, string>();
  for (const t of outline) {
    turnOfMessage.set(t.userMessageId, t.userMessageId);
    if (t.answerMessageId) turnOfMessage.set(t.answerMessageId, t.userMessageId);
  }
  /** The trace the right panel shows: the selected turn's, or the latest
   *  turn's when nothing is selected (the running turn during a live
   *  turn, the last finished turn otherwise). */
  const shownTrace =
    (selectedTurnId ? traces.find((t) => t.turnId === selectedTurnId) ?? null : null) ??
    (traces.length > 0 ? traces[traces.length - 1] : null);
  // Unified task state (Stage 6): authoritative trace state from the main
  // process; old traces derive from their recorded outcome/tool receipts.
  const latestTrace = traces.length > 0 ? traces[traces.length - 1] : null;
  const taskState: TaskState | null = latestTrace
    ? (busy && latestTrace.outcome !== 'running' ? 'running'
      : latestTrace.taskState ?? deriveTaskState({ outcome: latestTrace.outcome, toolErrors: latestTrace.tools.map(t => t.error) }))
    : (busy ? 'running' : null);

  /** Scroll spy (v0.2.24): the outline highlights the turn whose question
   *  is nearest above the top of the visible message area. */
  const handleMessagesScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const distanceFromBottom = list.scrollHeight - list.scrollTop - list.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 120;
    setShowJumpToBottom(distanceFromBottom >= 120 && list.scrollHeight > list.clientHeight + 120);
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const listRect = list.getBoundingClientRect();
      let active: string | null = null;
      for (const turn of buildOutline(messages)) {
        const el = document.getElementById(`msg-${turn.userMessageId}`);
        if (!el) continue;
        if (el.getBoundingClientRect().top - listRect.top <= 120) active = turn.userMessageId;
        else break;
      }
      setActiveTurnId(active);
    });
  };

  /** Outline click (v0.2.24): scroll that Q&A into view, highlight it
   *  briefly, and show its trace in the right panel. */
  const selectOutlineTurn = (turn: OutlineTurn) => {
    setSelectedTurnId(turn.userMessageId);
    setTraceOpen(true);
    void window.agent.settings.set('trace-open', 'true').catch(() => undefined);
    const el = document.getElementById(`msg-${turn.userMessageId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setHighlightTurnId(turn.userMessageId);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => setHighlightTurnId(null), 2000);
    }
  };

  const pendingPhoto=useRef<{epoch:number;sendText?:string} | null>(null);
  const draftKey=JSON.stringify([projectId,chatId]);
  const drafts=useRef(new Map<string,{input:string;uploads:UploadedFile[]}>());
  const currentDraft=useRef({input,uploads});
  React.useLayoutEffect(()=>{currentDraft.current={input,uploads};},[input,uploads]);
  const submitting=useRef(new Set<string|null>());
  const send = async (text: string) => {
    // Record an explicit Enter during encoding. A changed draft, failed
    // capture or chat switch revokes this pending submission.
    if(pendingPhoto.current&&uploadLock.current&&!cameraOpen&&!busy&&!isCallActive(call)){
      pendingPhoto.current.sendText=text;
      return;
    }
    const trimmed=text.trim();
    const imagesOnly=uploads.length>0&&uploads.every(u=>u.attachment?.mimeType.startsWith('image/'));
    const fullText=trimmed || (uploads.length&&!imagesOnly?'Please read and describe the attached files.':'');
    if((!fullText&&!imagesOnly)||busy||uploading||uploadLock.current||submitting.current.has(chatId)||cameraOpen)return;
    submitting.current.add(chatId);
    let id=chatId;
    const epoch=draftEpoch.current;
    const submissionId=crypto.randomUUID();
    const optimisticId='draft-'+submissionId;
    try {
    if (!id) {
      const chat = await window.agent.chats.create(trimmed.slice(0, 48) || 'Chat', projectId);
      if(epoch!==draftEpoch.current)return;
      id = chat.id;
      onChatCreated(id, projectId);
    }
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    const displayText=fullText;
    const pending=uploads.flatMap(u=>u.attachment?[u.attachment]:[]);
    setMessages((m) => [
      ...m,
      {
        id: optimisticId,
        chatId: id!,
        role: 'user',
        kind: 'user-request',
        requestId: submissionId,
        content: displayText,
        createdAt: new Date().toISOString(),
        attachments: pending.map(toMessageAttachment),
      },
    ]);
    drafts.current.delete(draftKey);
    currentDraft.current={input:'',uploads:[]};
    setInput('');setUploads([]);
    // A new question takes over the trace panel (v0.2.24): the panel
    // follows the running turn until the user picks another one.
    setSelectedTurnId(null);
    setStreamState((prev) => startChatTurn(prev, id!));
    const receipt=await window.agent.chats.send(
      id,
      fullText,
      pending.map((p) => ({
        filename: p.filename,
        mimeType: p.mimeType,
        base64: p.base64,
        draftId: p.draftId,
        thumbnailBase64: p.thumbnailBase64,
      })),
      undefined,submissionId,
    );
    if(receipt===null && chatIdRef.current===id){
      setMessages(rows=>rows.filter(row=>row.id!==optimisticId));
      setInput(current=>current||text);
      setUploads(current=>[...uploads,...current]);
      setNotice('Message was not saved. Your attachments are back in the draft.');
    }else if(receipt===null){
      const key=JSON.stringify([projectId,id]);
      const draft=drafts.current.get(key);
      drafts.current.set(key,{input:draft?.input||text,uploads:[...uploads,...(draft?.uploads??[])]});
    }
    } catch(error){
      if(id)setStreamState(prev=>finishChatTurn(prev,id!));
      if(chatIdRef.current===id)setNotice('Could not confirm submission. Check chat history before retrying.');
    } finally {submitting.current.delete(chatId);}
  };

  useEffect(()=>{
    if(uploading||uploadLock.current)return;
    const pending=pendingPhoto.current;
    pendingPhoto.current=null;
    if(pending?.epoch===draftEpoch.current&&pending.sendText===input&&!busy&&!isCallActive(call)){
      void send(input);
    }
  },[uploading,uploads]);

  const onFilesSelected = async (files: File[]) => {
    if (!files.length || busy || uploadLock.current || isCallActive(call)) return;
    const epoch=draftEpoch.current;
    uploadLock.current = true;
    setUploading(true);
    const issues:string[]=[];
    try {
      for(const file of files){
        if(file.size>MAX_UPLOAD_BYTES){issues.push(`"${file.name}" exceeds 25 MB and was not attached.`);continue;}
        try{
          const dataUrl=await readFileAsDataUrl(file);
          const base64=dataUrl.split(',')[1]??'';
          const mime=file.type||(/\.png$/i.test(file.name)?'image/png':/\.jpe?g$/i.test(file.name)?'image/jpeg':/\.webp$/i.test(file.name)?'image/webp':/\.gif$/i.test(file.name)?'image/gif':'application/octet-stream');
          const attachment=await makePendingAttachment(file.name,mime,base64);
          if(epoch!==draftEpoch.current)return;
          setUploads(old=>[...old,{filename:file.name,text:'',truncated:false,method:'pending',attachment}]);
        }catch(e){issues.push(`${file.name}: ${String(e)}`);}
      }
      if(epoch===draftEpoch.current)setNotice(issues.join(' '));
    }finally{uploadLock.current=false;setUploading(false);if(fileInputRef.current)fileInputRef.current.value='';}
  };

  const draftEpoch=useRef(0);
  React.useLayoutEffect(()=>{
    const draft=drafts.current.get(draftKey);
    drafts.current.delete(draftKey);
    setUploads(draft?.uploads??[]);
    setInput(draft?.input??'');
    setNotice('');
    setCameraOpen(false);
    setRecording(false);
    return ()=>{
      const saved=currentDraft.current;
      if(saved.input||saved.uploads.length)drafts.current.set(draftKey,saved);
      draftEpoch.current++;
      pendingPhoto.current=null;
      dictationGenRef.current++;
      const recorder=mediaRef.current;
      mediaRef.current=null;
      if(recorder){
        recorder.ondataavailable=null;
        recorder.onstop=null;
        if(recorder.state!=='inactive')recorder.stop();
        recorder.stream.getTracks().forEach(track=>track.stop());
      }
      cameraStreamRef.current?.getTracks().forEach(track=>track.stop());
      cameraStreamRef.current=null;
    };
  },[chatId,projectId]);
  const openCamera = async () => {
    const epoch=draftEpoch.current;
    setNotice('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
      if(epoch!==draftEpoch.current||cameraStreamRef.current){
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      cameraStreamRef.current = stream;
      setCameraOpen(true);
    } catch {
      if(epoch===draftEpoch.current)setNotice('Camera unavailable — the browser could not access the camera. Check that a camera is connected and allowed for this app.');
    }
  };

  const closeCamera = () => {
    cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    cameraStreamRef.current = null;
    setCameraOpen(false);
  };

  const takePhoto = async () => {
    const video = videoRef.current;
    if(!video||uploadLock.current||submitting.current.has(chatId))return;
    if(!video.videoWidth||!video.videoHeight||video.readyState<2){
      setNotice('Wait for the camera preview before taking a photo.');
      return;
    }
    const epoch=draftEpoch.current;
    pendingPhoto.current={epoch};
    uploadLock.current=true;
    setUploading(true);
    try {
      const canvas=document.createElement('canvas');
      canvas.width=video.videoWidth;
      canvas.height=video.videoHeight;
      const ctx=canvas.getContext('2d');
      if(!ctx)throw Error('Could not capture the photo.');
      ctx.drawImage(video,0,0);
      closeCamera();
      const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',0.92));
      if(!blob||blob.size>MAX_UPLOAD_BYTES)throw Error('Could not attach the photo. Please retake it.');
      const filename='photo-'+crypto.randomUUID()+'.jpg';
      const attachment=await makePendingAttachment(filename,'image/jpeg',(await blobToDataUrl(blob)).split(',')[1]);
      if(epoch===draftEpoch.current){
        setUploads(old=>[...old,{filename,text:'',truncated:false,method:'pending',attachment}]);
        setNotice('');
      }
    } catch(error){
      pendingPhoto.current=null;
      if(epoch===draftEpoch.current)setNotice(String(error));
    } finally {
      uploadLock.current=false;
      setUploading(false);
    }
  };

  /** One interim transcription round for the live mic dictation
   *  (v0.2.30): transcribe the audio recorded SO FAR and stream the
   *  words into the composer while the microphone is still on. Best
   *  effort — a failed round shows no error, the final transcription
   *  on stop is the one that counts. Rounds never overlap (a round
   *  still running skips the tick), and a stale result from an earlier
   *  recording is ignored by generation. */
  const transcribeInterim = async (chunks: Blob[], mimeType: string, gen: number) => {
    if (gen !== dictationGenRef.current || dictationBusyRef.current) return;
    const dictation = dictationRef.current;
    if (!dictation || dictation.finished) return;
    dictationBusyRef.current = true;
    const seq = ++dictationSeqRef.current;
    try {
      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size === 0) return;
      const base64 = await blobToBase64(blob);
      const audioPath = await window.agent.voice.saveRecording(base64, blob.type);
      const text = await window.agent.voice.transcribe(audioPath);
      if (gen !== dictationGenRef.current) return;
      if (dictation.applyInterim(text, seq)) {
        const next = dictation.text;
        const prev = lastDictationTextRef.current;
        lastDictationTextRef.current = next;
        setInput((cur) => (cur === prev ? next : cur));
      }
    } catch {
      // Interim rounds are best-effort: never surface an error here.
    } finally {
      dictationBusyRef.current = false;
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      mediaRef.current?.stop();
      setRecording(false);
      return;
    }
    const gen=++dictationGenRef.current;
    let acquired:MediaStream|undefined;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      acquired=stream;
      if(gen!==dictationGenRef.current){
        stream.getTracks().forEach(track=>track.stop());
        return;
      }
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];

      dictationSeqRef.current = 0;
      dictationBusyRef.current = false;
      // The composer text at the start is the base: interim words are
      // appended to it, and the final transcription replaces them.
      const dictation = new LiveDictation(input);
      dictationRef.current = dictation;
      lastDictationTextRef.current = input;
      // A 2 s timeslice makes ondataavailable fire during the recording,
      // so each round can transcribe the audio so far — words appear in
      // the composer while the user is still speaking (v0.2.30). The
      // accumulated chunks form one valid webm file (the first chunk
      // carries the header), so the sidecar decodes them as-is.
      recorder.ondataavailable = (e) => {
        chunks.push(e.data);
        void transcribeInterim(chunks, recorder.mimeType || 'audio/webm', gen);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if(gen!==dictationGenRef.current)return;
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const base64 = await blobToBase64(blob);
          const audioPath = await window.agent.voice.saveRecording(base64, blob.type);
          const text = await window.agent.voice.transcribe(audioPath);
          if (gen !== dictationGenRef.current) return;
          dictation.applyFinal(text);
          const next = dictation.text;
          const prev = lastDictationTextRef.current;
          lastDictationTextRef.current = next;
          if (next.trim()) {
            setVoiceError('');
            setInput((cur) => (cur === prev ? next : cur));
          } else {
            setVoiceError('Voice input produced no text — the recording may have been empty or the voice engine could not transcribe it. Check Settings → Voice.');
          }
        } catch (e) {
          if (gen !== dictationGenRef.current) return;
          setVoiceSetupOffered(true);
          setVoiceError(`Voice input failed: ${e instanceof Error ? e.message : String(e)} Check Settings → Voice to make sure the voice engine is installed.`);
        }
      };
      mediaRef.current = recorder;
      recorder.start(2000);
      setRecording(true);
    } catch {
      acquired?.getTracks().forEach(track=>track.stop());
      if(gen===dictationGenRef.current)setVoiceError('Microphone unavailable. Check microphone permission and device selection.');
    }
  };

  // ---- Streaming speech (v0.2.30) ---------------------------------------
  // Sentences are synthesized and played one at a time, in order, so the
  // voice starts with the first sentence while the answer is still
  // streaming instead of waiting for the whole reply. One player serves
  // both "Read aloud" and call mode; the queue is the single choke
  // point, so stopping it (End call, Stop, a new Read aloud) stops
  // every voice at once.

  /** Stop all speech playback at once: clear the queue, retire the
   *  generation (a late audio event can never restart it), and stop the
   *  audio element that is playing. Called by End call, Stop, and a new
   *  Read aloud. Also stops lip-sync so the mouth closes at once. */
  const cancelSpeechQueue = () => {
    speechGenRef.current += 1;
    speechQueueRef.current = [];
    speechDrainedRef.current = null;
    speechChunkResolveRef.current?.(false);
    speechChunkResolveRef.current = null;
    amplitudeDriverRef.current?.stop();
    amplitudeDriverRef.current = null;
    if (mouthLevelRef) mouthLevelRef.current = 0;
    const audio = speechAudioRef.current ?? callAudioRef.current;
    speechAudioRef.current = null;
    callAudioRef.current = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // Already stopped.
      }
      audio.src = '';
    }
    setSpeakingNow(false);
  };

  /** Play one chunk's audio file. Resolves true when it played to the
   *  end, false when it was stopped (generation retired) or failed —
   *  a failed chunk is skipped, never fatal. While it plays, the
   *  lip-sync driver reads the REAL audio amplitude and drives the
   *  avatar's mouth (v0.2.36) — no fake timer. */
  const playSpeechAudio = (dataUrl: string, gen: number): Promise<boolean> => {
    return new Promise((resolve) => {
      const audio = new Audio(dataUrl);
      speechAudioRef.current = audio;
      callAudioRef.current = audio;
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        // Stop lip-sync with the sound: the mouth must close when the
        // voice stops, not stay open from the last level.
        amplitudeDriverRef.current?.stop();
        amplitudeDriverRef.current = null;
        if (mouthLevelRef) mouthLevelRef.current = 0;
        if (speechChunkResolveRef.current === done) speechChunkResolveRef.current = null;
        if (speechAudioRef.current === audio) speechAudioRef.current = null;
        if (callAudioRef.current === audio) callAudioRef.current = null;
        resolve(ok);
      };
      speechChunkResolveRef.current = done;
      audio.onended = () => done(true);
      audio.onerror = () => done(true);
      void audio.play().catch(() => done(true));
      amplitudeDriverRef.current = createSpeechAmplitude(audio, (level) => {
        if (mouthLevelRef) mouthLevelRef.current = level;
      });
      if (gen !== speechGenRef.current) done(false);
    });
  };

  /** Drain the speech queue in order. Returns how many chunks played,
   *  how many failed to synthesize, and the last synthesis error (so a
   *  total failure still says why). When it empties, the avatar stops
   *  speaking and the registered drain callback runs (call mode uses it
   *  to listen for the next turn). A second caller while a drain is in
   *  progress is a no-op — the queue is already being played. */
  const playSpeechQueue = async (): Promise<{ played: number; failed: number; lastError: string }> => {
    if (speechPlayingRef.current) return { played: 0, failed: 0, lastError: '' };
    speechPlayingRef.current = true;
    const gen = speechGenRef.current;
    let played = 0;
    let failed = 0;
    let lastError = '';
    try {
      while (speechQueueRef.current.length > 0) {
        if (gen !== speechGenRef.current) return { played, failed, lastError };
        const chunk = speechQueueRef.current.shift()!;
        setSpeakingNow(true);
        let dataUrl = '';
        try {
          dataUrl = await window.agent.voice.speak(chunk.text, chunk.voice);
        } catch (e) {
          // A failed synthesis never stalls the queue — skip the chunk,
          // but remember the error so a total failure still says why.
          failed += 1;
          lastError = e instanceof Error ? e.message : String(e);
          continue;
        }
        if (gen !== speechGenRef.current || !dataUrl) continue;
        const ok = await playSpeechAudio(dataUrl, gen);
        if (!ok) return { played, failed, lastError };
        played += 1;
      }
      return { played, failed, lastError };
    } finally {
      speechPlayingRef.current = false;
      if (gen === speechGenRef.current) {
        setSpeakingNow(false);
        const drained = speechDrainedRef.current;
        speechDrainedRef.current = null;
        drained?.();
      }
    }
  };

  /** Enqueue one cleaned sentence for speech, with the voice that
   *  matches the sentence's language (v0.2.30). */
  const enqueueSpeechSentence = (sentence: string) => {
    const clean = sentence.trim();
    if (!clean) return;
    speechQueueRef.current.push({ text: clean, voice: resolveSpeechVoice(clean, storedVoiceRef.current) });
  };

  const speak = async (text: string) => {
    // During a call the call loop owns the speaker — a Read aloud tap
    // would fight it, so it is ignored until the call ends.
    if (isCallActive(callRef.current)) return;
    const prepared = prepareSpeechText(text, CALL_SPEECH_MAX_CHARS);
    if (prepared.empty) {
      setVoiceError('There is nothing to read aloud in this answer.');
      return;
    }
    // Cancel any read-aloud already playing, then speak the cleaned
    // answer sentence by sentence — the voice starts with the first
    // sentence instead of waiting for the whole answer to synthesize.
    cancelSpeechQueue();
    for (const sentence of splitSpeechSentences(prepared.text)) enqueueSpeechSentence(sentence);
    setVoiceError('');
    const result = await playSpeechQueue();
    if (result.played === 0 && result.failed > 0) {
      setVoiceError(`Read aloud failed: ${result.lastError} Check Settings → Voice to make sure the voice engine is installed.`);
    }
  };

  // ---- Call mode (v0.2.20) -------------------------------------------------
  // A continuous voice conversation: listen -> transcribe -> send ->
  // speak -> listen again. The microphone is never live while the
  // assistant is speaking, so the speaker can never feed back into the
  // next turn. Every async continuation checks the generation and the
  // call phase, so ending the call retires the whole loop at once.

  /** Stop the call's TTS audio, if any is playing. The speech queue is
   *  the single choke point (v0.2.30), so stopping it stops every voice
   *  at once — the current chunk, the queued sentences, and any late
   *  audio event from a retired generation. */
  const stopCallAudio = () => {
    cancelSpeechQueue();
  };

  /** Stop the call's microphone recording and silence polling, and
   *  release the stream. Stopping the recorder fires its onstop, which
   *  runs the transcribe step — unless the generation already moved on
   *  (the call ended), in which case onstop bails out. */
  const stopCallRecorder = () => {
    if (callPollRef.current) {
      clearInterval(callPollRef.current);
      callPollRef.current = null;
    }
    const recorder = callRecorderRef.current;
    callRecorderRef.current = null;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Already stopped.
      }
    }
    callStreamRef.current?.getTracks().forEach((t) => t.stop());
    callStreamRef.current = null;
    const ctx = callAudioCtxRef.current;
    callAudioCtxRef.current = null;
    if (ctx) void ctx.close().catch(() => undefined);
  };

  /** Reset the streaming-speech state for a new call turn: no sentences
   *  spoken yet, the full 500-character spoken budget available again. */
  const resetCallSpeech = () => {
    callSpeechRef.current = { spokenSentences: 0, spokenChars: 0, truncated: false };
    callSpeechStoppedRef.current = false;
  };

  /** Enqueue one cleaned sentence of a call answer for speech, within
   *  the turn's spoken budget. The 500-character cap is per TURN
   *  (v0.2.30 decision, see BUILD_STATUS.md): streaming changes how the
   *  words are delivered, not how many are read aloud. A sentence that
   *  does not fit the remaining budget ends the spoken part of the turn
   *  — the full answer stays on screen. Returns false when the budget
   *  is spent. */
  const enqueueCallSentence = (sentence: string): boolean => {
    const clean = sentence.trim();
    if (!clean) return true;
    const state = callSpeechRef.current;
    if (state.spokenChars >= CALL_SPEECH_MAX_CHARS) return false;
    if (clean.length > CALL_SPEECH_MAX_CHARS - state.spokenChars) {
      if (!state.truncated) {
        state.truncated = true;
        setCallState((prev) => ({ ...prev, notice: 'Reading the first part aloud — the full answer is on screen.' }));
      }
      return false;
    }
    state.spokenChars += clean.length;
    state.spokenSentences += 1;
    speechQueueRef.current.push({ text: clean, voice: resolveSpeechVoice(clean, storedVoiceRef.current) });
    return true;
  };

  /** One recorded utterance finished: transcribe it and, when there is
   *  text, send it as a normal chat message. An empty transcription
   *  parks the call in 'waiting' — the call stays open, the user taps
   *  the microphone to try again, and no empty message is ever sent. */
  const finishUtteranceAudio = async (chunks: Blob[], mimeType: string, gen: number) => {
    if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
    setCallState((prev) => beginTranscribing(prev));
    try {
      const blob = new Blob(chunks, { type: mimeType });
      const base64 = await blobToBase64(blob);
      const audioPath = await window.agent.voice.saveRecording(base64, blob.type);
      const text = await window.agent.voice.transcribe(audioPath);
      if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
      if (!text.trim()) {
        setCallState((prev) =>
          beginWaiting(prev, "I didn't catch that — tap the microphone to try again, or End the call to type instead."),
        );
        return;
      }
      setCallState((prev) => beginAnswering(prev));
      resetCallSpeech();
      await send(text);
    } catch (e) {
      if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
      setCallState((prev) =>
        beginWaiting(
          prev,
          `Voice input failed: ${e instanceof Error ? e.message : String(e)} Tap the microphone to try again, or End the call to type instead.`,
        ),
      );
    }
  };

  /** Start listening for one spoken turn. The phase moves to 'listening'
   *  first, then the microphone opens; silence detection (see the
   *  CALL_* constants) ends the turn by itself, and the "Done speaking"
   *  button ends it by hand. When the analyser is unavailable the turn
   *  still works — the button and the 2-minute cap are the backstops. */
  const startListening = async () => {
    const gen = callGenRef.current;
    if (!isCallActive(callRef.current)) return;
    setCallState((prev) => beginListening(prev));
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      callStopPendingRef.current = false;
      if (gen !== callGenRef.current) return;
      setCallState((prev) =>
        beginWaiting(prev, 'Microphone unavailable — the browser could not access the microphone. Tap the microphone to try again, or End the call to type instead.'),
      );
      return;
    }
    if (gen !== callGenRef.current || !isCallActive(callRef.current)) {
      callStopPendingRef.current = false;
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    callStreamRef.current = stream;
    const recorder = new MediaRecorder(stream);
    callRecorderRef.current = recorder;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    // heardSpeech lives in this closure: the onstop handler below and
    // the silence poll below share it. A turn with no speech at all
    // skips the Whisper round-trip and waits for the user instead.
    let heardSpeech = false;
    recorder.onstop = () => {
      if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
      const manualStop = manualStopRef.current;
      manualStopRef.current = false;
      if (!heardSpeech && !manualStop) {
        setCallState((prev) =>
          beginWaiting(prev, "I didn't hear anything — tap the microphone to try again, or End the call to type instead."),
        );
        return;
      }
      void finishUtteranceAudio(chunks, recorder.mimeType || 'audio/webm', gen);
    };
    let analyser: AnalyserNode | null = null;
    try {
      const audioCtx = new AudioContext();
      callAudioCtxRef.current = audioCtx;
      // The analyser only produces data while the context is running;
      // resume it explicitly so a context created outside a user
      // gesture still hears the microphone.
      void audioCtx.resume().catch(() => undefined);
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
    } catch {
      // Analyser unavailable — the turn still works via the button/cap.
      analyser = null;
    }
    const data = new Uint8Array(analyser ? analyser.fftSize : 0);
    let lastSoundAt = Date.now();
    const startedAt = Date.now();
    callPollRef.current = setInterval(() => {
      if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
      if (analyser) {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        if (Math.sqrt(sum / data.length) > CALL_RMS_THRESHOLD) {
          heardSpeech = true;
          lastSoundAt = Date.now();
        }
      }
      const now = Date.now();
      if (heardSpeech && now - lastSoundAt >= CALL_SILENCE_MS) {
        stopCallRecorder();
      } else if (!heardSpeech && now - startedAt >= CALL_NO_SPEECH_TIMEOUT_MS) {
        stopCallRecorder();
      } else if (now - startedAt >= CALL_MAX_UTTERANCE_MS) {
        stopCallRecorder();
      }
    }, CALL_ANALYSER_POLL_MS);
    try {
      recorder.start();
    } catch {
      stopCallRecorder();
      if (gen !== callGenRef.current) return;
      setCallState((prev) =>
        beginWaiting(prev, 'Could not start recording. Tap the microphone to try again, or End the call to type instead.'),
      );
      return;
    }
    // A "Done speaking" tap that arrived while the microphone was
    // still opening (v0.2.30): end the turn now that the recorder
    // exists — its onstop transcribes what was recorded.
    if (callStopPendingRef.current) {
      callStopPendingRef.current = false;
      stopCallRecorder();
    }
  };

  /** Finish speaking a call answer (v0.2.30): the turn is done
   *  streaming, so speak whatever is left — the complete sentences the
   *  streaming effect has not reached yet, plus the trailing fragment.
   *  Sentences already spoken during the stream are never repeated
   *  (callSpeechRef counts them). When nothing is left to say, listen
   *  again at once instead of lingering in the speaking phase; when the
   *  queue is still playing, move to 'speaking' and listen again when
   *  it drains. An answer with nothing speakable, or a playback
   *  failure, skips straight to listening — the call never stalls on a
   *  voice problem. */
  const finishCallSpeech = (text: string) => {
    const gen = callGenRef.current;
    const prepared = prepareSpeechText(text, CALL_SPEECH_MAX_CHARS);
    if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
    if (prepared.empty) {
      setCallState((prev) => ({
        ...prev,
        notice: 'That answer has nothing to read aloud — it is on screen. Tap the microphone to continue.',
      }));
      void startListening();
      return;
    }
    // The streaming effect may have spoken part of this answer already;
    // skip those sentences and speak only the rest, within the budget.
    // (prepareSpeechText already capped the text at 500 chars, so the
    // budget check here only stops at a sentence that straddles it.)
    const state = callSpeechRef.current;
    const { complete, rest } = splitCompleteSentences(prepared.text);
    const remaining = [...complete.slice(state.spokenSentences), ...(rest ? [rest] : [])];
    let enqueued = 0;
    for (const sentence of remaining) {
      if (!enqueueCallSentence(sentence)) break;
      enqueued += 1;
    }
    if (prepared.truncated && !state.truncated) {
      state.truncated = true;
      setCallState((prev) => ({ ...prev, notice: 'Reading the first part aloud — the full answer is on screen.' }));
    }
    if (speechQueueRef.current.length === 0 && !speechPlayingRef.current) {
      // Nothing left to say (all of it was spoken during the stream, or
      // the budget was already spent) — listen again at once.
      void startListening();
      return;
    }
    setCallState((prev) => beginSpeaking(prev));
    speechDrainedRef.current = () => {
      if (gen !== callGenRef.current || !isCallActive(callRef.current)) return;
      if (callRef.current.phase !== 'speaking') return;
      void startListening();
    };
    void playSpeechQueue();
  };

  /** Interrupt the spoken answer and listen again. */
  const stopSpeaking = () => {
    if (callRef.current.phase !== 'speaking') return;
    stopCallAudio();
    void startListening();
  };

  /** Start a call. The voice engine is checked first: a call that
   *  cannot hear or speak is never started — the user keeps typing
   *  instead, with a plain-language reason. */
  const beginCall = async () => {
    if (isCallActive(callRef.current)) return;
    try {
      const status = await window.agent.voice.status();
      if (!status.ready) {
        setVoiceError(status.detail);
        setVoiceSetupOffered(true);
        return;
      }
    } catch (e) {
      setVoiceError(`Could not check the voice engine: ${e instanceof Error ? e.message : String(e)} Keep typing instead.`);
      return;
    }
    callGenRef.current += 1;
    spokenMessageIdRef.current = '';
    resetCallSpeech();
    setCallState((prev) => startCall(prev, Date.now()));
    // Unlock audio playback with a short silent sound, so the first
    // spoken answer (which can arrive minutes after this tap) is
    // allowed to play.
    try {
      await new Audio(SILENT_WAV_DATA_URL).play().catch(() => undefined);
    } catch {
      // Unlock is best-effort; a speak failure still falls back to text.
    }
    void startListening();
  };

  const prepareVoiceHere=async()=>{
    if(voiceSetupBusy)return;
    setVoiceSetupBusy(true);setVoiceError('Preparing voice…');
    const off=window.agent.setup.onProgress((raw)=>{const p=raw as {stage?:string;detail?:string};if(p.stage==='voice'&&p.detail)setVoiceError(p.detail);});
    try {
      await window.agent.setup.installVoice();
      const status = await window.agent.voice.status();
      if (!status.ready) throw new Error(status.detail);
      setVoiceSetupOffered(false);
      setVoiceError('Voice is ready. Click the call button to speak.');
    }
    catch(e){setVoiceError('Voice setup did not finish: '+(e instanceof Error?e.message:String(e)));}
    finally{off();setVoiceSetupBusy(false);}
  };

  /** End the call from any phase: retire the generation, release the
   *  microphone and the speaker, and — when a turn is still running —
   *  abort it like Stop, keeping the partial answer as a message. */
  const endCallNow = () => {
    callGenRef.current += 1;
    callStopPendingRef.current = false;
    stopCallAudio();
    stopCallRecorder();
    setCallState((prev) => endCall(prev));
    if (busy) void stop();
  };

  /** True while a call is open — the composer is typed input's
   *  counterpart, so it locks while the call owns the conversation. */
  const inCall = isCallActive(call);

  return (
    <div className="chat-layout">
      {outlineOpen && (
        <OutlinePanel
          turns={outline}
          activeTurnId={activeTurnId}
          selectedTurnId={selectedTurnId}
          onSelect={selectOutlineTurn}
          onClose={() => {
            setOutlineOpen(false);
            void window.agent.settings.set('outline-open', 'false').catch(() => undefined);
          }}
        />
      )}
      <div className="chat-center" onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}}} onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();void onFilesSelected(Array.from(e.dataTransfer.files));}}} onPaste={e=>{const file=Array.from(e.clipboardData.items).find(i=>i.kind==='file'&&i.type.startsWith('image/'))?.getAsFile();if(file){e.preventDefault();void onFilesSelected([file]);}}}>
      <div className="messages" ref={listRef} onScroll={handleMessagesScroll}>
        {messages.length === 0 && !streaming && !thinkingText && (
          <div className="empty">
            Ask anything, or tell the agent to do something: check email, add a reminder,
            look something up, or draft a reply. Outward actions always ask for approval first.
          </div>
        )}
        {messages.filter((m) => (m.kind ?? (m.role === 'user' ? 'user-request' : 'assistant-result')) === (m.role === 'user' ? 'user-request' : 'assistant-result')).map((m) => (
          <div
            key={m.id}
            id={`msg-${m.id}`}
            className={`msg ${m.role === 'user' ? 'user' : 'assistant'}${turnOfMessage.get(m.id) === highlightTurnId ? ' msg-highlight' : ''}`}
          >
            <div className="role">{m.role === 'user' ? 'You' : 'ZEN'}</div>
            {m.role === 'assistant' ? (
              <>
                <MessageContent content={m.content} />
                {/* Files ZEN created this turn (v0.2.23): the card
                    with the real path + Open / Open-folder buttons sits
                    under the answer that mentions the file. */}
                <MessageAttachments attachments={m.attachments ?? []} />
              </>
            ) : (
              <UserMessageContent content={m.content} attachments={m.attachments ?? []} />
            )}
            {(m.role === 'assistant' || m.role === 'user') && (
              <div className="actions">
                <button className="btn" onClick={() => void copyText(m.id, m.role==='user' ? splitMessageContext(m.content).text : m.content)}>
                  {copiedId === m.id ? 'Copied' : 'Copy'}
                </button>
                {m.role==='assistant' ? <button className="btn" onClick={() => speak(m.content)}>Read aloud</button> : <button className="btn" disabled={busy} onClick={()=>{setInput(splitMessageContext(m.content).text);inputRef.current?.focus();}}>Edit / reuse text</button>}
              </div>
            )}
          </div>
        ))}
        {/* Thinking/action progress renders in the right panel only
            (owner 2026-12-17); main chat keeps the compact task-state
            bar below the messages. */}
        {streaming && (
          <div className="msg assistant">
            <div className="role">ZEN</div>
            <MessageContent content={streaming} streaming />
          </div>
        )}
      </div>
      {showJumpToBottom && (
        <button className="btn jump-to-bottom" onClick={() => scrollMessagesToBottom(true)} aria-label="Jump to latest message">
          ↓ Latest
        </button>
      )}
      {taskState && (
        <div className="task-state-bar" role="status" aria-label={`Task state: ${TASK_STATE_LABELS[taskState]}`}>
          <span className={`task-state-dot task-state-${taskState}`} aria-hidden="true" />
          <span>{TASK_STATE_LABELS[taskState]}</span>
        </div>
      )}
      {voiceError && (
        <div style={{ padding: '8px 16px', color: '#dc2626', fontSize: 13 }}>
          {voiceError} {voiceSetupOffered && <button className="btn primary" disabled={voiceSetupBusy} onClick={()=>void prepareVoiceHere()}>{voiceSetupBusy?'Preparing…':'Set up voice (download)'}</button>} <button className="btn" disabled={voiceSetupBusy} onClick={() => {setVoiceError('');setVoiceSetupOffered(false);}}>Dismiss</button>
        </div>
      )}
      {position!=null&&position!==0&&(
        <div role="status" style={{padding:'8px 16px'}}>
          {position===-1?'Paused before execution. Resume while ZEN is open.':`Saved. Waiting for local execution (queue position ${position}).`}{' '}
          {task?.id&&<button className="btn" onClick={()=>void window.agent.chats.pauseQueued(task.chat,task.id!,position!==-1)
            .catch(()=>setNotice('Could not update the queue.'))}>{position===-1?'Resume':'Pause'}</button>}
          {' '}Stop cancels this request.
        </div>
      )}
      {notice && (
        <div style={{ padding: '8px 16px', color: '#dc2626', fontSize: 13 }}>
          {notice} <button className="btn" onClick={() => setNotice('')}>Dismiss</button>
        </div>
      )}
      {cameraReadyNote && (
        <div style={{ padding: '8px 16px', color: '#166534', fontSize: 13 }}>
          {cameraReadyNote} <button className="btn" onClick={() => setCameraReadyNote('')}>Dismiss</button>
        </div>
      )}
      {visionStatus && !visionStatus.installed &&
        (visionStatus.download.state === 'downloading' || visionStatus.download.state === 'waiting-retry' || visionStatus.download.state === 'failed') && (
        <div style={{ padding: '4px 16px 0', fontSize: 13 }}>
          <span className="muted">
            Camera model downloading in the background
            {visionStatus.download.progress !== null ? ` — ${Math.round(visionStatus.download.progress * 100)}%` : ''}
            {visionStatus.download.state === 'waiting-retry' || visionStatus.download.state === 'failed' ? ' (retrying — check your internet connection if this keeps failing)' : ''}.
          </span>
          {visionStatus.download.progress !== null && (
            <div className="progress" style={{ marginTop: 4 }}>
              <div style={{ width: `${Math.min(100, Math.max(0, Math.round(visionStatus.download.progress * 100)))}%` }} />
            </div>
          )}
        </div>
      )}
      {browserStatus &&
        (browserStatus.state === 'downloading' || browserStatus.state === 'waiting-retry' || browserStatus.state === 'failed') && (
        <div style={{ padding: '4px 16px 0', fontSize: 13 }}>
          <span className="muted">
            Web browser downloading in the background
            {browserStatus.progress !== null ? ` — ${Math.round(browserStatus.progress * 100)}%` : ''}
            {browserStatus.state === 'waiting-retry' || browserStatus.state === 'failed' ? ' (retrying — check your internet connection if this keeps failing)' : ''}.
          </span>
          {browserStatus.progress !== null && (
            <div className="progress" style={{ marginTop: 4 }}>
              <div style={{ width: `${Math.min(100, Math.max(0, Math.round(browserStatus.progress * 100)))}%` }} />
            </div>
          )}
        </div>
      )}
      {imageSetup &&
        (imageSetup.state === 'setting-up' || imageSetup.state === 'downloading' || imageSetup.state === 'waiting-retry' || imageSetup.state === 'failed') && (
        <div style={{ padding: '4px 16px 0', fontSize: 13 }}>
          <span className="muted">
            {imageSetup.state === 'failed'
              ? `Picture setup failed${imageSetup.detail ? `: ${imageSetup.detail.slice(0, 200)}` : ''} — ask me to draw again after it is fixed.`
              // v0.2.34 — this line only renders while the setup is
              // still running (never 'ready'), so the shown percentage
              // is capped at 99%: 0.999 rounds to 100, and a "(100%)"
              // next to "downloading in the background" is the exact
              // contradiction from the 2026-11-30 09:11 screenshot.
              : `Picture engine downloading in the background${imageSetup.detail ? ` — ${imageSetup.detail}` : ''}${imageSetup.progress !== null ? ` (${Math.min(99, Math.round(imageSetup.progress * 100))}%)` : ''}${imageSetup.state === 'waiting-retry' ? ' (retrying — check your internet connection if this keeps failing)' : ''}.`}
          </span>
          {imageSetup.progress !== null && imageSetup.state !== 'failed' && (
            <div className="progress" style={{ marginTop: 4 }}>
              <div style={{ width: `${Math.min(99, Math.max(0, Math.round(imageSetup.progress * 100)))}%` }} />
            </div>
          )}
        </div>
      )}
      {uploads.map((upload,index) => (
        <div key={index} style={{ padding: '8px 16px', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
          {upload.attachment?.thumbnailDataUrl && (
            <img
              src={upload.attachment.thumbnailDataUrl}
              alt=""
              style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 8, flexShrink: 0 }}
            />
          )}
          <span>
            Attached: {upload.filename} (ready to process)
          </span>
          <button className="btn" style={{ marginLeft: 8 }} onClick={() => {if(pendingPhoto.current)delete pendingPhoto.current.sendText;setUploads(old=>old.filter((_,i)=>i!==index));}}>Remove</button>
        </div>
      ))}
      {inCall && (
        <div className="call-panel" role="status" aria-label="Voice call">
          <span className="call-dot" aria-hidden="true" />
          <div className="call-info">
            <div>
              <strong>{callPhaseLabel(call.phase)}</strong>
              <span className="muted">
                {' · '}
                {Math.floor(callElapsed / 60)}:{String(callElapsed % 60).padStart(2, '0')}
                {call.turns > 0 ? ` · ${call.turns} turn${call.turns === 1 ? '' : 's'}` : ''}
              </span>
            </div>
            {call.notice && <div className="call-notice">{call.notice}</div>}
          </div>
          <div className="call-actions">
            {call.phase === 'listening' && (
              <button
                className="btn"
                onClick={() => {
                  manualStopRef.current = true;
                  // The recorder may not exist yet (the microphone is
                  // still opening): remember the tap so startListening
                  // ends the turn as soon as it starts (v0.2.30).
                  if (callRecorderRef.current) stopCallRecorder();
                  else callStopPendingRef.current = true;
                }}
                aria-label="Done speaking"
              >
                Done speaking
              </button>
            )}
            {call.phase === 'waiting' && (
              <button className="btn primary" onClick={() => void startListening()} aria-label="Speak">
                Speak
              </button>
            )}
            {call.phase === 'speaking' && (
              <button className="btn" onClick={stopSpeaking} aria-label="Stop speaking">
                Stop speaking
              </button>
            )}
            <button className="btn danger" onClick={endCallNow} aria-label="End call">
              End call
            </button>
          </div>
        </div>
      )}
      {browser && !(browser.mode==='idle'&&!browser.hasTaskContext&&!browser.closingSoon) && <div className="row" style={{display:'flex',gap:8,alignItems:'center',flexWrap:'wrap',padding:'8px 16px'}}>
        <span role="status">{browser.mode==='closed'?'Browser closed after inactivity — your place and browsing context are saved':browser.mode==='manual'?'You control the browser — ZEN is paused until you Resume':browser.mode==='paused'?'Browser paused — Resume to let ZEN continue':browser.mode==='idle'?'Browser ready — click the page yourself anytime (ZEN pauses until Resume), or ask ZEN to search or read it':'ZEN is reading the page'}</span>
        {browser.mode==='running'&&<button className="btn" title="Pause ZEN before its next browser action" onClick={()=>controlBrowser('pause')}>Pause</button>}
        {browser.mode!=='manual'&&browser.mode!=='closed'&&<button className="btn" title="Take control yourself, for example to sign in or solve a CAPTCHA. ZEN waits until you Resume." onClick={()=>controlBrowser('manual')}>Take over</button>}
        {(browser.mode==='manual'||browser.mode==='paused')&&<button className="btn" title="Hand the browser back to ZEN" onClick={()=>controlBrowser('resume')}>Resume</button>}
        {browser.mode==='closed'
          ?<><button className="btn primary" onClick={()=>controlBrowser('reopen')}>Reopen browser</button>
            <button className="btn" title="Dismiss this notice and forget the saved browsing context" onClick={()=>controlBrowser('stop')}>Dismiss</button></>
          :<button className="btn" onClick={()=>controlBrowser('stop')}>Stop browser</button>}
        <small>ZEN acts read-only{browser.mode==='manual'||browser.mode==='paused'?' · Stays open while you control it':browser.hasTaskContext?' · Stays open while this task is active':browser.closingSoon&&browser.closesAt?` · Closing soon (about ${Math.max(1,Math.round((browser.closesAt-Date.now())/1000))}s) — click the page or send a message to keep it open`:browser.mode==='idle'?' · Closes after 5 minutes with no task active':''}</small>
      </div>}
      <div className="composer">
        <input
          ref={fileInputRef}
          type="file"
          accept={UPLOAD_ACCEPT}
          style={{ display: 'none' }}
          multiple
          onChange={(e) => void onFilesSelected(Array.from(e.target.files??[]))}
        />
        <div className="composer-actions">
          <button className="btn" disabled={busy||inCall} onClick={()=>void openSkills()}>Skills</button>
          <button
            className={`icon-btn${outlineOpen ? ' active' : ''}`}
            onClick={() => {
              const next = !outlineOpen;
              setOutlineOpen(next);
              void window.agent.settings.set('outline-open', String(next)).catch(() => undefined);
            }}
            title={outlineOpen ? 'Hide outline' : 'Show outline'}
            aria-label={outlineOpen ? 'Hide outline' : 'Show outline'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" /></svg>
          </button>
          <button
            className={`icon-btn${traceOpen ? ' active' : ''}`}
            onClick={() => {
              const next = !traceOpen;
              setTraceOpen(next);
              void window.agent.settings.set('trace-open', String(next)).catch(() => undefined);
            }}
            title={traceOpen ? 'Hide how this was solved' : 'Show how this was solved'}
            aria-label={traceOpen ? 'Hide how this was solved' : 'Show how this was solved'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>
          </button>
          <button
            className={`composer-thinking${thinkingEnabled ? ' active' : ''}`}
            onClick={() => onThinkingChanged?.(!thinkingEnabled)}
            disabled={busy || inCall}
            title={thinkingEnabled ? 'Thinking on — the model thinks step by step before answering hard questions' : 'Thinking off — the model answers directly (faster)'}
            aria-label="Thinking"
            aria-pressed={thinkingEnabled}
          >
            Thinking
          </button>
          <div className="composer-menu-wrap">
            <button
              className="icon-btn"
              onClick={() => setMenuOpen((v) => !v)}
              disabled={busy || uploading || inCall}
              title="Add photos & files, camera, web search, email, calendar"
              aria-label="More actions"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
            </button>
            {menuOpen && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 30 }} onClick={() => setMenuOpen(false)} />
                <div className="chat-menu composer-menu">
                  {COMPOSER_MENU_ITEMS.map((item) => (
                    <button key={item.id} onClick={() => runMenuAction(item.id)}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <button
            className={`icon-btn${recording ? ' recording' : ''}`}
            onClick={() => void toggleRecording()}
            disabled={busy || inCall}
            title={recording ? 'Stop recording' : 'Voice input'}
            aria-label={recording ? 'Stop recording' : 'Voice input'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="23" /><line x1="8" y1="23" x2="16" y2="23" /></svg>
          </button>
          <button
            className="icon-btn"
            onClick={() => void openCamera()}
            disabled={busy || uploading || inCall}
            title="Camera"
            aria-label="Camera"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg>
          </button>
          <button
            className={`icon-btn${inCall ? ' in-call' : ''}`}
            onClick={() => {
              if (inCall) endCallNow();
              else void beginCall();
            }}
            disabled={uploading || (busy && !inCall)}
            title={inCall ? 'End call' : 'Call — talk with ZEN'}
            aria-label={inCall ? 'End call' : 'Start a call'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" /></svg>
          </button>
        </div>
        {uploading && <span className="muted" style={{ fontSize: 13, flexShrink: 0 }}>Uploading…</span>}
        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => {if(pendingPhoto.current)delete pendingPhoto.current.sendText;setInput(e.target.value);}}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); }
          }}
          placeholder={inCall ? "You're on a call — tap End call to type again." : 'Type a message or drop a file…'}
          disabled={inCall}
        />
        {busy ? (
          <button className="btn" onClick={() => void stop()}>Stop</button>
        ) : (
          <button className="btn primary" onClick={() => void send(input)} disabled={(!input.trim() && !uploads.length) || inCall || uploading}>
            Send
          </button>
        )}
      </div>
      </div>
      {traceOpen && (
        <TracePanel
          trace={shownTrace}
          onClose={() => {
            setTraceOpen(false);
            void window.agent.settings.set('trace-open', 'false').catch(() => undefined);
          }}
        />
      )}
      {skillsOpen && <div className="modal-backdrop" onClick={()=>setSkillsOpen(false)}><div className="modal" onClick={e=>e.stopPropagation()} style={{maxHeight:'80vh',overflow:'auto'}}>
        <h3>Personal Skills</h3><p>Saved workflows are selected by the local LLM when relevant. Review drafts before saving.</p>
        {skillError && <p role="alert">{skillError}</p>}
        {skills.map(s=><div key={s.id} style={{marginBottom:12}}><strong>{s.name} (v{s.version})</strong><p>{s.description}</p><button className="btn" onClick={()=>setSkillDraft({...s,steps:[...s.steps]})}>Edit</button> <button className="btn" onClick={async()=>{try{await window.agent.skills.delete(s.id);setSkills(await window.agent.skills.list());}catch(e){setSkillError(String(e));}}}>Delete</button></div>)}
        <button className="btn" disabled={!chatId||skillBusy||busy} onClick={async()=>{if(!chatId)return;setSkillBusy(true);setSkillError('');try{setSkillDraft(await window.agent.skills.draft(chatId));}catch(e){setSkillError(String(e));}finally{setSkillBusy(false);}}}>{skillBusy?'Extracting workflow…':'Create skill from conversation'}</button>
        {skillDraft && <div><label>Name<input value={skillDraft.name} onChange={e=>setSkillDraft({...skillDraft,name:e.target.value})}/></label><label>Description<textarea value={skillDraft.description} onChange={e=>setSkillDraft({...skillDraft,description:e.target.value})}/></label><label>Steps (one per line)<textarea rows={8} value={skillDraft.steps.join('\n')} onChange={e=>setSkillDraft({...skillDraft,steps:e.target.value.split('\n')})}/></label><button className="btn primary" onClick={async()=>{try{await window.agent.skills.save(skillDraft);setSkillDraft(null);setSkills(await window.agent.skills.list());}catch(e){setSkillError(String(e));}}}>Approve & save</button> <button className="btn" onClick={()=>setSkillDraft(null)}>Discard draft</button></div>}
        <button className="btn" onClick={()=>setSkillsOpen(false)}>Close</button>
      </div></div>}
      {cameraOpen && (
        <div className="modal-backdrop" onClick={closeCamera}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Camera</h3>
            <video ref={videoRef} autoPlay playsInline style={{ width: '100%', borderRadius: 8 }} />
            <p className="muted">Take a photo to attach it to your draft. Add your question and press Send when ready.</p>
            {notice && <p role="alert">{notice}</p>}
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn" onClick={closeCamera}>Cancel</button>
              <button className="btn primary" onClick={() => void takePhoto()}>Take photo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.split(',')[1] ?? '');
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/** The optimistic message's view of a pending attachment (data URLs so
 *  the thumbnail shows before the reload brings the stored files). */
function toMessageAttachment(p: PendingAttachment): MessageAttachment {
  return {
    kind: p.mimeType.toLowerCase().startsWith('image/') ? 'image' : 'file',
    filename: p.filename,
    mimeType: p.mimeType,
    size: Math.floor((p.base64.length * 3) / 4),
    storedPath: '',
    dataUrl: p.dataUrl,
    thumbnailDataUrl: p.thumbnailDataUrl,
  };
}

/** Downscale an image data URL to a JPEG thumbnail (max side px). Returns
 *  null when the image cannot be decoded — the caller keeps the original. */
async function downscaleImage(dataUrl: string, maxSide: number): Promise<string | null> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode the image.'));
    image.src = dataUrl;
  });
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  if (!blob) return null;
  return blobToDataUrl(blob);
}

/** Build a pending attachment from original bytes: the original is kept
 *  as-is, and images get a derived thumbnail for the bubble. */
async function makePendingAttachment(
  filename: string,
  mimeType: string,
  base64: string,
): Promise<PendingAttachment> {
  const draftId=crypto.randomUUID();
  const dataUrl = `data:${mimeType || 'application/octet-stream'};base64,${base64}`;
  if (!mimeType.toLowerCase().startsWith('image/')) {
    return { draftId, filename, mimeType, base64, dataUrl };
  }
  const thumbDataUrl = await downscaleImage(dataUrl, ATTACHMENT_THUMBNAIL_PX).catch(() => null);
  if (!thumbDataUrl) return { draftId, filename, mimeType, base64, dataUrl };
  return {
    draftId,
    filename,
    mimeType,
    base64,
    thumbnailBase64: thumbDataUrl.split(',')[1] ?? '',
    dataUrl,
    thumbnailDataUrl: thumbDataUrl,
  };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
