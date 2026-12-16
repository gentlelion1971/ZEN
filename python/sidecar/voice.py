#!/usr/bin/env python3
"""Voice sidecar for the ZEN desktop app.

A stdio JSON-lines process launched by the Electron app as a child process.
It provides offline speech-to-text (faster-whisper) and text-to-speech
(Piper) over a tiny line-based JSON protocol.

Protocol (one JSON object per line on stdin, one JSON object per line on
stdout; all logs go to stderr, never stdout):

    {"type": "ping"}
      -> {"type": "pong", "ready": true, "stt": true, "tts": true}

    {"type": "transcribe", "audioPath": "<abs path to wav/webm/mp3>",
     "model": "tiny"}
      -> {"type": "transcript", "text": "...", "language": "zh"}
      or {"type": "error", "message": "..."}

    {"type": "speak", "text": "...", "voice": "zh_CN-huayan-medium",
     "outPath": "<abs path to write wav>"}
      -> {"type": "spoken", "audioPath": "<same outPath>"}
      or {"type": "error", "message": "..."}

    {"type": "shutdown"}
      -> exits 0 cleanly. Exits cleanly on stdin EOF as well.

Voice model files live under VOICE_DATA_DIR/models/ (environment variable).
When VOICE_DATA_DIR is not set, the default is a "models" folder next to
this script (next to the frozen exe when built with PyInstaller), or
%LOCALAPPDATA%/ZEN/voice/models on Windows. The Electron app should
set VOICE_DATA_DIR to its voice data directory (the folder its first-run
wizard downloads the Piper models into) so the sidecar finds them.

Usage:
    python voice.py            # run the stdio loop
    python voice.py --check    # print {"ok": true} or a JSON error if a
                               # required package is missing (no models
                               # are loaded in this mode)

Only the Python standard library is imported at module load time. The
heavy ML packages (faster-whisper, piper-tts) are imported lazily, inside
the functions that need them, so `--check` works and reports missing
packages instead of crashing at import time, and so the module stays
importable in environments where the ML packages are not installed.
"""

import json
import os
import sys
import tempfile
import urllib.request
import wave

DEFAULT_VOICE = "zh_CN-huayan-medium"
FALLBACK_VOICE = "en_US-lessac-medium"
DEFAULT_STT_MODEL = "tiny"

PIPER_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"

# Known Piper voices: voice id -> HuggingFace repo sub-path (without the
# file name) and the file stem. Both the .onnx model and the .onnx.json
# config are needed. Keep this in sync with PIPER_VOICES in
# src/main/setup.ts, which downloads the same files during setup.
KNOWN_VOICES = {
    "zh_CN-huayan-medium": {
        "repo_path": "zh/zh_CN/huayan/medium",
        "file_stem": "zh_CN-huayan-medium",
    },
    "en_US-lessac-medium": {
        "repo_path": "en/en_US/lessac/medium",
        "file_stem": "en_US-lessac-medium",
    },
}

# Lazily loaded singletons: model size -> WhisperModel, voice id -> PiperVoice.
_stt_models = {}
_tts_voices = {}


def log(message):
    """Write a log line to stderr only. Stdout is reserved for protocol JSON."""
    print(message, file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# Paths (must work when frozen with PyInstaller --onefile, where __file__
# points inside a temporary bundle directory, so never rely on __file__).
# ---------------------------------------------------------------------------

def _app_dir():
    """Directory holding the running script, or the frozen exe."""
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    try:
        return os.path.dirname(os.path.abspath(__file__))
    except NameError:
        # __file__ is not defined (e.g. run from an embedded interpreter).
        return os.path.dirname(os.path.abspath(sys.argv[0]))


def models_dir():
    """Primary directory that holds the Piper .onnx / .onnx.json files."""
    env_dir = os.environ.get("VOICE_DATA_DIR")
    if env_dir:
        return os.path.join(env_dir, "models")
    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            return os.path.join(local_app_data, "ZEN", "voice", "models")
    return os.path.join(_app_dir(), "models")


def _models_search_dirs():
    """Directories searched for an already-downloaded voice, in order.

    The primary dir comes first; a "models" folder next to the script/exe
    is a fallback so a bundled voice still works when VOICE_DATA_DIR
    points elsewhere.
    """
    dirs = [models_dir()]
    next_to_app = os.path.join(_app_dir(), "models")
    if next_to_app not in dirs:
        dirs.append(next_to_app)
    return dirs


# ---------------------------------------------------------------------------
# Piper voice files: find locally, download on demand.
# ---------------------------------------------------------------------------

def _voice_file_paths(directory, voice_id):
    stem = KNOWN_VOICES[voice_id]["file_stem"]
    onnx = os.path.join(directory, stem + ".onnx")
    config = os.path.join(directory, stem + ".onnx.json")
    return onnx, config


def _find_voice_files(voice_id):
    """Return (onnx_path, config_path) if both files exist somewhere, else None."""
    for directory in _models_search_dirs():
        onnx, config = _voice_file_paths(directory, voice_id)
        if os.path.isfile(onnx) and os.path.isfile(config):
            return onnx, config
    return None


def _download_file(url, dest_path):
    """Download a URL to dest_path (via a temp file, then renamed)."""
    tmp_path = dest_path + ".tmp"
    log("Downloading %s ..." % url)
    request = urllib.request.Request(url, headers={"User-Agent": "ZENVoice/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response:
        if response.status != 200:
            raise RuntimeError("Download failed (HTTP %s): %s" % (response.status, url))
        with open(tmp_path, "wb") as out_file:
            while True:
                chunk = response.read(1024 * 256)
                if not chunk:
                    break
                out_file.write(chunk)
    os.replace(tmp_path, dest_path)
    log("Downloaded %s" % dest_path)


def ensure_voice_files(voice_id):
    """Make sure a voice's .onnx and .onnx.json exist; download if missing.

    Returns (onnx_path, config_path). Raises RuntimeError with a clear
    message when the voice is unknown or the download fails (e.g. offline).
    """
    if voice_id not in KNOWN_VOICES:
        known = ", ".join(sorted(KNOWN_VOICES))
        raise RuntimeError("Unknown voice: %s (known voices: %s)" % (voice_id, known))

    found = _find_voice_files(voice_id)
    if found is not None:
        return found

    target_dir = models_dir()
    os.makedirs(target_dir, exist_ok=True)
    info = KNOWN_VOICES[voice_id]
    onnx_path, config_path = _voice_file_paths(target_dir, voice_id)
    for suffix in (".onnx", ".onnx.json"):
        url = PIPER_BASE_URL + info["repo_path"] + "/" + info["file_stem"] + suffix
        dest = os.path.join(target_dir, info["file_stem"] + suffix)
        if not os.path.isfile(dest):
            _download_file(url, dest)
    if not (os.path.isfile(onnx_path) and os.path.isfile(config_path)):
        raise RuntimeError("Voice files missing after download: %s" % voice_id)
    return onnx_path, config_path


# ---------------------------------------------------------------------------
# Speech-to-text (faster-whisper, loaded lazily).
# ---------------------------------------------------------------------------

def _get_stt_model(model_size, *, allow_download=True):
    if model_size in _stt_models:
        return _stt_models[model_size]
    from faster_whisper import WhisperModel

    log("Loading faster-whisper model: %s (cpu, int8)" % model_size)
    # Reuse a complete existing local snapshot before fetching anything.
    # New weights belong on the selected resource volume, not the system drive.
    from faster_whisper.utils import download_model
    managed = os.path.join(models_dir(), "whisper-cache")
    for cache in (managed, None):
        try:
            snapshot = download_model(model_size, cache_dir=cache, local_files_only=True)
            if all(os.path.isfile(os.path.join(snapshot, name))
                   for name in ("config.json", "model.bin", "tokenizer.json")):
                break
        except (OSError, ValueError):
            continue
    else:
        if not allow_download:
            raise RuntimeError("Local Whisper snapshot is incomplete")
        snapshot = download_model(model_size, cache_dir=managed)
    model = WhisperModel(snapshot, device="cpu", compute_type="int8", local_files_only=True)
    _stt_models[model_size] = model
    return model


def _decode_recording(path):
    """Supply Whisper with mono 16 kHz float samples without legacy av.open arguments."""
    import av
    import numpy as np

    converter = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    chunks = []
    with av.open(path, mode="r") as recording:
        for frame in recording.decode(audio=0):
            chunks.extend(out.to_ndarray().reshape(-1) for out in converter.resample(frame))
        chunks.extend(out.to_ndarray().reshape(-1) for out in converter.resample(None))
    if not chunks:
        raise ValueError("Recording contains no audio samples.")
    return np.concatenate(chunks)


def transcribe(audio_path, model_size=DEFAULT_STT_MODEL):
    """Transcribe an audio file; returns (text, language).

    Accepts wav, webm (Electron MediaRecorder output), mp3 and anything
    else faster-whisper can decode via av. Raises RuntimeError/FileNotFoundError
    with a clear message when the file is missing or undecodable.
    """
    if not audio_path:
        raise ValueError("transcribe: 'audioPath' is required")
    if not os.path.isfile(audio_path):
        raise FileNotFoundError("The microphone recording is no longer available.")

    # Check the capture before loading weights or attempting a model download.
    # Keep recording paths and raw native exceptions out of the UI protocol.
    try:
        samples = _decode_recording(audio_path)
    except Exception as exc:
        raise RuntimeError("The audio recording could not be decoded. Check the recording format and voice installation.") from exc
    if not samples.size or not samples.any():
        raise RuntimeError("The recording was silent. Check the selected microphone and its input level.")
    try:
        model = _get_stt_model(model_size or DEFAULT_STT_MODEL)
    except Exception as exc:
        raise RuntimeError("The speech model could not be loaded. Check the voice model installation in Settings.") from exc
    try:
        # Let Whisper detect the spoken language for each recording.
        segments, info = model.transcribe(samples)
        text = "".join(segment.text for segment in segments).strip()
    except Exception as exc:
        raise RuntimeError("Speech recognition failed after the recording was decoded.") from exc
    if not text:
        raise RuntimeError("No speech was recognized in the recording.")
    language = getattr(info, "language", None) or "unknown"
    return text, language


# ---------------------------------------------------------------------------
# Text-to-speech (Piper, loaded lazily).
# ---------------------------------------------------------------------------

def verify_speech_output():
    """Exercise both installed Piper voices without downloading or using private audio."""
    for voice_id in KNOWN_VOICES:
        if _find_voice_files(voice_id) is None:
            raise RuntimeError("Local Piper voice is missing.")
        # Load the exact voice, not the fallback in speak().
        voice = _get_tts_voice(voice_id)
        phrase = "ZEN voice check." if voice_id == FALLBACK_VOICE else "语音测试。"
        with tempfile.TemporaryDirectory(prefix="zen-voice-check-") as directory:
            output = os.path.join(directory, "check.wav")
            if hasattr(voice, "synthesize_wav"):
                with wave.open(output, "wb") as wav_file:
                    voice.synthesize_wav(phrase, wav_file)
            else:
                with open(output, "wb") as wav_file:
                    voice.synthesize(phrase, wav_file)
            samples = _decode_recording(output)
            if len(samples) < 1600 or not samples.any():
                raise RuntimeError("Speech synthesis produced silent or incomplete audio.")


def _is_ascii_only(text):
    try:
        text.encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


def _get_tts_voice(voice_id):
    if voice_id in _tts_voices:
        return _tts_voices[voice_id]
    from piper import PiperVoice

    onnx_path, config_path = ensure_voice_files(voice_id)
    log("Loading Piper voice: %s" % voice_id)
    voice = PiperVoice.load(onnx_path, config_path)
    _tts_voices[voice_id] = voice
    return voice


def speak(text, voice_id, out_path):
    """Synthesize text to a wav file; returns the out path.

    Falls back to the English voice when the text is ASCII-only and the
    requested (Chinese) voice cannot be loaded. Raises RuntimeError with a
    clear message when synthesis fails.
    """
    if not text or not text.strip():
        raise ValueError("speak: 'text' must not be empty")
    if not out_path:
        raise ValueError("speak: 'outPath' is required")
    if voice_id not in KNOWN_VOICES:
        known = ", ".join(sorted(KNOWN_VOICES))
        raise RuntimeError("Unknown voice: %s (known voices: %s)" % (voice_id, known))

    voice = None
    last_error = None
    try:
        voice = _get_tts_voice(voice_id)
    except Exception as exc:  # missing files, download failure, load failure
        last_error = exc
        log("Could not load voice %s: %s" % (voice_id, exc))

    if voice is None and _is_ascii_only(text) and voice_id != FALLBACK_VOICE:
        log("Falling back to %s for ASCII-only text" % FALLBACK_VOICE)
        try:
            voice = _get_tts_voice(FALLBACK_VOICE)
        except Exception as exc:
            last_error = exc

    if voice is None:
        raise RuntimeError(
            "Could not load voice %s: %s" % (voice_id, last_error)
        )

    parent = os.path.dirname(os.path.abspath(out_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    try:
        # piper-tts >= 1.3 renamed the wav-writing API: synthesize(text)
        # now only yields audio chunks, and synthesize_wav(text, wav_file)
        # writes them into an open wave.Wave_write object. Older versions
        # wrote the wav from synthesize(text, wav_file) directly.
        # Prefer synthesize_wav when present; fall back for old versions.
        # (Calling synthesize() with a file object silently produces
        # nothing in new versions because it returns a lazy generator.)
        if hasattr(voice, "synthesize_wav"):
            with wave.open(out_path, "wb") as wav_file:
                voice.synthesize_wav(text, wav_file)
        else:
            with open(out_path, "wb") as wav_file:
                voice.synthesize(text, wav_file)
    except Exception as exc:
        raise RuntimeError("Speech synthesis failed: %s" % exc) from exc
    if not os.path.isfile(out_path) or os.path.getsize(out_path) <= 44:
        # 44 bytes is just an empty wav header: no audio was produced.
        raise RuntimeError("Speech synthesis produced no audio for %r" % text)
    return out_path


# ---------------------------------------------------------------------------
# --check mode: verify the ML packages import, without loading any model.
# ---------------------------------------------------------------------------

# Verify the decoder used by the microphone independently of speech weights.
def _av_version():
    """Installed PyAV version string, or None when PyAV is not installed."""
    try:
        import av

        return getattr(av, "__version__", None) or "unknown"
    except Exception:
        return None


def check():
    """Return (ok, missing, detail, av_version) for the packages this sidecar needs."""
    missing = []
    for module, what in (
        ("faster_whisper", "faster-whisper (STT)"),
        ("piper", "piper-tts (TTS)"),
    ):
        try:
            __import__(module)
        except Exception as exc:  # ImportError or a broken native dependency
            missing.append("%s: %s" % (what, exc))
    av_version = _av_version()
    try:
        sample = _decode_recording(os.path.join(os.path.dirname(__file__), "voice-check.webm"))
        if len(sample) < 16000 or not sample.any():
            raise ValueError("Speech sample is silent or incomplete")
    except Exception as exc:
        missing.append("PyAV %s audio decode failed: %s" % (av_version, exc))
    if missing:
        detail = "Missing or broken packages: " + "; ".join(missing)
        return False, missing, detail, av_version
    return True, [], "faster-whisper and piper-tts are importable", av_version


# ---------------------------------------------------------------------------
# JSON-lines protocol loop.
# ---------------------------------------------------------------------------

def _send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def _error(message):
    _send({"type": "error", "message": str(message)})


def handle_message(message):
    """Handle one decoded request object and send exactly one response."""
    if not isinstance(message, dict):
        _error("Request must be a JSON object")
        return True
    msg_type = message.get("type")

    if msg_type == "ping":
        _send({"type": "pong", "ready": True, "stt": True, "tts": True})
        return True

    if msg_type == "shutdown":
        return False

    if msg_type == "transcribe":
        try:
            text, language = transcribe(
                message.get("audioPath"),
                message.get("model") or DEFAULT_STT_MODEL,
            )
            _send({"type": "transcript", "text": text, "language": language})
        except Exception as exc:
            _error(exc)
        return True

    if msg_type == "speak":
        try:
            out_path = speak(
                message.get("text", ""),
                message.get("voice") or DEFAULT_VOICE,
                message.get("outPath"),
            )
            _send({"type": "spoken", "audioPath": out_path})
        except Exception as exc:
            _error(exc)
        return True

    _error("Unknown message type: %r" % (msg_type,))
    return True


def run_loop():
    """Read JSON lines from stdin until EOF or a shutdown message."""
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError as exc:
            _error("Invalid JSON: %s" % exc)
            continue
        try:
            if not handle_message(message):
                return 0
        except Exception as exc:  # a handler must never kill the loop
            log("Handler error: %s" % exc)
            try:
                _error(exc)
            except Exception:
                pass
    return 0


def package_directory(root, candidate=None):
    """Resolve only a direct child of the managed Python installation."""
    import re
    if candidate is None:
        try:
            with open(os.path.join(root, "voice-active.txt"), encoding="ascii") as pointer:
                candidate = pointer.read(128).strip()
        except FileNotFoundError:
            return None
    if not re.fullmatch(r"voice-packages-[A-Za-z0-9]{6}", candidate):
        raise ValueError("Invalid voice package selection")
    directory = os.path.join(root, candidate)
    if not os.path.isdir(directory) or os.path.realpath(directory) != os.path.join(os.path.realpath(root), candidate):
        raise ValueError("Invalid voice package directory")
    return directory


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    # Keep stdout/stderr as UTF-8 on Windows consoles; JSON output itself
    # is ASCII-escaped, but log lines may contain non-ASCII paths.
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    if "--check-speech" in argv:
        # Never open the microphone. Only the explicit installation path may
        # fetch missing weights. Routine status checks stay offline.
        if "--provision" not in argv:
            os.environ["HF_HUB_OFFLINE"] = "1"
        ok, _, detail, av_version = check()
        if ok:
            stage = "speech model"
            try:
                _get_stt_model(DEFAULT_STT_MODEL, allow_download="--provision" in argv)
                stage = "speech decoding and recognition"
                text, _ = transcribe(argv[argv.index("--check-speech") + 1])
                words = set(text.lower().replace(".", "").split())
                ok = len(words.intersection({"quick", "brown", "fox", "lazy", "dog"})) >= 3
                detail = "Speech sample recognized." if ok else "Speech sample did not match."
                if ok:
                    stage = "speech synthesis"
                    verify_speech_output()
                    detail = "Speech recognition and synthesis verified."
            except Exception as exc:
                ok = False
                cause = exc.__cause__ or exc
                detail = "Could not verify %s (%s). Use Voice setup to repair." % (stage, type(cause).__name__)
        print(json.dumps({"ok": ok, "speech_verified": ok, "tts_verified": ok, "decoder_verified": ok, "detail": detail, "av_version": av_version}))
        return 0 if ok else 1

    if "--check" in argv:
        ok, _missing, detail, av_version = check()
        if ok:
            print(json.dumps({"ok": True, "decoder_verified": True, "av_version": av_version}))
            return 0
        print(json.dumps({"ok": False, "error": detail, "av_version": av_version}))
        return 1

    log("Voice sidecar started (pid %s)" % os.getpid())
    try:
        return run_loop()
    finally:
        log("Voice sidecar exiting")


if __name__ == "__main__":
    if not getattr(sys, "frozen", False):
        candidate = None
        if "--check-speech" in sys.argv and "--candidate" in sys.argv:
            candidate = sys.argv[sys.argv.index("--candidate") + 1]
        packages = package_directory(os.path.dirname(sys.executable), candidate)
        if packages:
            sys.path.insert(0, packages)
    sys.exit(main())
