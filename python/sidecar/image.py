#!/usr/bin/env python3
"""Image sidecar for the OpenBuddy desktop app (v0.2.26).

A stdio JSON-lines process launched by the Electron app as a child
process, mirroring the voice sidecar (python/sidecar/voice.py). It
draws pictures from a text description with a local Stable Diffusion
1.5 model (sd-legacy/stable-diffusion-v1-5, ~4 GB) — fully offline,
no account, no API key.

Protocol (one JSON object per line on stdin, one JSON object per line
on stdout; all logs go to stderr, never stdout):

    {"type": "ping"}
      -> {"type": "pong", "ready": true, "cuda": true}

    {"type": "check"}
      -> {"type": "check-result", "ok": true, "detail": "..."}
      or {"type": "error", "message": "..."}

    {"type": "generate", "prompt": "a cat catching a mouse",
     "outPath": "<abs path to write png>", "width": 512,
     "height": 512, "steps": 25, "seed": 42}
      -> {"type": "generated", "imagePath": "<same outPath>"}
      or {"type": "error", "message": "..."}

    {"type": "release"}
      -> {"type": "released"} — drop the loaded pipeline and free its
      video memory so the chat model can load back onto the card.
      The process stays alive; the next generate reloads lazily.

    {"type": "shutdown"}
      -> exits 0 cleanly. Exits cleanly on stdin EOF as well.

The model files live under IMAGE_DATA_DIR/models/sd-1.5 (environment
variable, set by the Electron app). When IMAGE_DATA_DIR is not set,
the default is %LOCALAPPDATA%/OpenBuddy/image/models on Windows, or a
"models" folder next to this script. The Electron app downloads the
model files itself (with progress + retry); this sidecar only LOADS
them from the local folder, never downloads anything.

VRAM: the chat model (qwen3:14b, ~9 GB) and this model (~4 GB) do
not fit together on a 12 GB card, so the Electron app unloads the
Ollama models before asking this sidecar to generate (see
src/main/image-model.ts). This sidecar also enables attention slicing
and VAE slicing to keep peak memory down.

Usage:
    python image.py            # run the stdio loop
    python image.py --check    # print {"ok": true} or a JSON error if a
                               # required package is missing or the model
                               # folder is not ready (no model is loaded
                               # in this mode)

Only the Python standard library is imported at module load time. The
heavy ML packages (torch, diffusers) are imported lazily, inside the
functions that need them, so `--check` works and reports missing
packages instead of crashing at import time.
"""

import gc
import json
import os
import re
import sys
import sysconfig

# Default image size and steps: 512x512 in 25 steps is fast on a
# 3060 (~20-30 s) and looks good; larger sizes cost much more VRAM.
DEFAULT_WIDTH = 512
DEFAULT_HEIGHT = 512
DEFAULT_STEPS = 25
DEFAULT_GUIDANCE = 7.5

MODEL_DIR_NAME = "sd-1.5"

# Lazily loaded pipeline singleton (one model, kept warm for the
# session so a second picture is fast).
_pipeline = None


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
    """Primary directory that holds the sd-1.5 model folder."""
    env_dir = os.environ.get("IMAGE_DATA_DIR")
    if env_dir:
        return os.path.join(env_dir, "models")
    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            return os.path.join(local_app_data, "OpenBuddy", "image", "models")
    return os.path.join(_app_dir(), "models")


def model_dir():
    """Folder holding the Stable Diffusion 1.5 diffusers files."""
    return os.path.join(models_dir(), MODEL_DIR_NAME)


def expected_sizes_path():
    """File the Electron app writes with the exact byte size of every
    model file it downloaded (from the server's Content-Length), so a
    file that stopped 1 KB short counts as incomplete instead of
    looking complete. It lives INSIDE the model folder (an extra file
    the pipeline ignores), keyed to that folder — never a global path,
    so a test model dir never reads or pollutes the real one."""
    return os.path.join(model_dir(), "expected-sizes.json")


def read_expected_sizes():
    """Expected byte sizes by relative model path, or {} when the app
    never recorded them (e.g. files downloaded by hand)."""
    try:
        with open(expected_sizes_path(), "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            return {str(k): int(v) for k, v in data.items() if isinstance(v, (int, float))}
    except Exception:
        pass
    return {}


def _file_complete(path, expected):
    """True when a file exists and is at least its expected size (when
    one is known). A file that stopped 1 KB short is incomplete."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return False
    if expected is not None and size < expected:
        return False
    return size > 0


def model_ready():
    """True when the model files the pipeline needs are all present
    AND complete. v0.2.32: existence alone is not enough — the user's
    downloader stalled on the last ~1 KB of every file, so a 99.9%
    file looked ready and then failed at load time. When the app
    recorded an expected size for a file, the file must reach it.
    v0.2.33: the image-processor settings file is required too
    (feature_extractor/preprocessor_config.json) — without it the
    loader refuses to start at all (2026-11-29 19:02).
    v0.2.34: the settings file counts at EITHER location — the
    canonical feature_extractor/ path, or the model root (the file
    the user was given to place by hand; the cat drew on 2026-11-29
    with ONLY the root file, because diffusers falls back to the
    root when the subfolder is absent). Requiring the subfolder file
    alone judged that machine "not downloaded yet" and left it stuck
    at "still downloading" with the model already on disk."""
    base = model_dir()
    expected = read_expected_sizes()
    needed = [
        ("model_index.json", os.path.join(base, "model_index.json")),
        ("unet/diffusion_pytorch_model.safetensors",
         os.path.join(base, "unet", "diffusion_pytorch_model.safetensors")),
        ("vae/diffusion_pytorch_model.safetensors",
         os.path.join(base, "vae", "diffusion_pytorch_model.safetensors")),
        ("text_encoder/model.safetensors",
         os.path.join(base, "text_encoder", "model.safetensors")),
    ]
    if not all(_file_complete(p, expected.get(rel)) for rel, p in needed):
        return False
    sub = os.path.join(base, "feature_extractor", "preprocessor_config.json")
    root = os.path.join(base, "preprocessor_config.json")
    return (
        _file_complete(sub, expected.get("feature_extractor/preprocessor_config.json"))
        or _file_complete(root, expected.get("preprocessor_config.json"))
    )


# Plain-language message for a missing image-processor settings file
# (v0.2.33) — identical to IMAGE_MISSING_PREPROCESSOR_MESSAGE in
# src/main/image-turn.ts; keep the two identical.
MISSING_PREPROCESSOR_MESSAGE = (
    "The picture model is missing a small settings file "
    "(preprocessor_config.json). I am downloading it now — ask me to "
    "draw the picture again in a moment."
)


def is_missing_image_processor_error(text):
    """True when an error is diffusers' loader refusing to start
    because the image-processor settings file is missing — the
    2026-11-29 19:02 failure. Mirrors isImageMissingFileError in
    src/main/image-turn.ts."""
    text = (text or "").lower()
    if not text:
        return False
    if ("can't load image processor" in text
            or "cannot load image processor" in text
            or "could not load image processor" in text
            or "couldn't load image processor" in text):
        return True
    return ("preprocessor_config.json" in text
            and ("image processor" in text
                 or "feature_extractor" in text
                 or "correct path to a directory" in text))


def _version_tuple(text):
    """Parse '4.57.1' (or '4.41.2rc1') into (4, 57, 1) for comparison.
    No `packaging` dependency — the sidecar only guarantees stdlib."""
    parts = []
    for piece in str(text or '').replace('-', '.').split('.'):
        digits = ''
        for ch in piece:
            if ch.isdigit():
                digits += ch
            else:
                break
        parts.append(int(digits) if digits else 0)
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts[:3])


def sanitize_error_message(text):
    """Strip anything that tells the USER to run a command from an error
    message. Diffusers' own version-gate error says "You can install it
    with pip: `pip install -U 'transformers>=4.41.2'`" — the app must
    install it itself, so that instruction must never reach the chat,
    the trace panel, or a toast. The version requirement itself ("needs
    transformers 4.41.2 or newer") is kept: it says what is missing,
    not what to type. Order matters: backticked commands first (a
    version number like 4.41.2 contains periods, so a sentence-based
    removal run first would stop at the first period and leave a
    fragment behind)."""
    out = str(text or '')
    # "pip install failed ..." is a description of what failed, not an
    # instruction — keep the meaning, drop the command name.
    out = re.sub(r'pip install failed', 'the picture-engine install failed', out, flags=re.IGNORECASE)
    # Backticked commands: `pip install -U 'transformers>=4.41.2'`.
    out = re.sub(r'`pip install[^`]*`', '', out, flags=re.IGNORECASE)
    # "You can install it with pip: ..." sentences (whatever is left of
    # them after the backticked command is gone).
    out = re.sub(r'you can install it with pip[^.\n]*\.?', '', out, flags=re.IGNORECASE)
    out = re.sub(r'install it with pip[^.\n]*\.?', '', out, flags=re.IGNORECASE)
    # Any remaining bare "pip install ..." fragment, to the end of the
    # line or sentence.
    out = re.sub(r'pip install[^\n.;]*', '', out, flags=re.IGNORECASE)
    # v0.2.33 — a missing image-processor settings file: name the
    # missing piece in plain language, never the loader's Windows path
    # or hub URL (the 2026-11-29 19:02 screenshot showed both).
    if is_missing_image_processor_error(out):
        return MISSING_PREPROCESSOR_MESSAGE
    # Backstop for any other error class: a Windows path or a hub URL
    # is still never user-facing text — strip them, keep the rest.
    out = re.sub(r'[A-Za-z]:\\[^\s\'"\)\]]+', 'the picture model folder', out)
    out = re.sub(r'https?://[^\s\'"\)\]]+', '', out)
    # Tidy up: collapse whitespace, drop spaces before punctuation,
    # collapse doubled periods left behind by the removals.
    out = re.sub(r'\s+', ' ', out).strip()
    out = re.sub(r'\s+([.,;:])', r'\1', out)
    out = re.sub(r'\.{2,}', '.', out)
    out = re.sub(r'\(\s*\)', '', out)
    out = re.sub(r'\s+', ' ', out).strip()
    return out


def diagnose_transformers():
    """First-principles evidence about the transformers the sidecar
    actually imports (v0.2.32): pip can report \"transformers==4.57.1
    already satisfied\" while the import still fails — the repair must
    be driven by what is really on sys.path, not by what pip believes.
    Reports the importable package's file + version, the installed
    dist-info version, every transformers package / dist-info found on
    sys.path in order, and whether the importable copy shadows the
    installed one (a stale copy earlier on sys.path, or a version
    mismatch between the importable package and the dist-info). The
    Electron app logs this to setup-log.txt and repairs from it."""
    info = {
        "importable": False,
        "file": None,
        "version": None,
        "dist_version": None,
        "purelib": None,
        "sys_path": list(sys.path),
        "packages": [],
        "dist_infos": [],
        "shadowed": False,
        "shadow_path": None,
        "reason": "",
    }
    try:
        info["purelib"] = sysconfig.get_paths().get("purelib")
    except Exception:
        info["purelib"] = None
    # Every transformers package and dist-info on sys.path, in order.
    for entry in sys.path:
        if not entry:
            continue
        pkg = os.path.join(entry, "transformers")
        if os.path.isdir(pkg):
            version = None
            init = os.path.join(pkg, "__init__.py")
            try:
                with open(init, "r", encoding="utf-8", errors="replace") as fh:
                    for line in fh:
                        m = re.match(r"""\s*__version__\s*=\s*['"]([^'"]+)['"]""", line)
                        if m:
                            version = m.group(1)
                            break
            except OSError:
                pass
            info["packages"].append({"path": pkg, "version": version})
        try:
            names = os.listdir(entry)
        except OSError:
            continue
        for name in names:
            if name.startswith("transformers-") and name.endswith(".dist-info"):
                version = None
                m = re.match(r"transformers-(.+)\.dist-info", name)
                if m:
                    version = m.group(1)
                info["dist_infos"].append(
                    {"path": os.path.join(entry, name), "version": version}
                )
    try:
        import importlib.metadata as md

        try:
            info["dist_version"] = md.version("transformers")
        except Exception:
            info["dist_version"] = None
    except Exception:
        pass
    try:
        import transformers  # noqa: F401

        info["importable"] = True
        info["file"] = getattr(transformers, "__file__", None)
        info["version"] = getattr(transformers, "__version__", None) or None
    except Exception as exc:
        info["importable"] = False
        info["reason"] = "transformers cannot be imported: %s" % (exc,)
    # Shadowing verdicts (first-principles, from the evidence above).
    # The precise rule: the dist-info for the installed version names
    # the site-packages it belongs to — the importable package must
    # live in that same directory. When it does not, a stale copy
    # earlier on sys.path shadows the installed one (this is the
    # user's case: pip reports 4.57.1 satisfied while the import
    # picks up an older copy elsewhere). Only when no dist-info names
    # the installed version do we fall back to the purelib check.
    purelib = info["purelib"]
    if info["importable"] and info["file"]:
        expected_pkg_dir = None
        if info["dist_version"]:
            for d in info["dist_infos"]:
                if d.get("version") == info["dist_version"]:
                    expected_pkg_dir = os.path.join(os.path.dirname(d["path"]), "transformers")
                    break
        actual_pkg_dir = os.path.dirname(os.path.abspath(info["file"]))
        if expected_pkg_dir is not None:
            if os.path.normcase(actual_pkg_dir) != os.path.normcase(os.path.abspath(expected_pkg_dir)):
                info["shadowed"] = True
                info["shadow_path"] = actual_pkg_dir
                info["reason"] = (
                    "The transformers being imported lives at %s, but the "
                    "installed transformers %s lives at %s — a stale copy "
                    "shadows the installed one."
                    % (info["file"], info["dist_version"], expected_pkg_dir)
                )
        elif purelib:
            norm_file = os.path.normcase(os.path.abspath(info["file"]))
            norm_lib = os.path.normcase(os.path.abspath(purelib))
            if not (norm_file == norm_lib or norm_file.startswith(norm_lib + os.sep)):
                info["shadowed"] = True
                info["shadow_path"] = actual_pkg_dir
                info["reason"] = (
                    "The transformers being imported lives outside the Python "
                    "site-packages (%s) — a stale copy shadows the installed one."
                    % (info["file"],)
                )
    if not info["shadowed"] and info["importable"] and info["version"] and info["dist_version"]:
        if _version_tuple(info["version"]) != _version_tuple(info["dist_version"]):
            info["shadowed"] = True
            info["reason"] = (
                "The importable transformers is %s but the installed "
                "package is %s — the importable copy is stale."
                % (info["version"], info["dist_version"])
            )
            if info["file"]:
                info["shadow_path"] = os.path.dirname(os.path.abspath(info["file"]))
    if not info["shadowed"] and len(info["dist_infos"]) > 1:
        versions = {d.get("version") for d in info["dist_infos"] if d.get("version")}
        if len(versions) > 1:
            info["shadowed"] = True
            info["reason"] = "Several transformers installs exist with different versions: %s." % (
                ", ".join(sorted(versions)),
            )
    return info


# ---------------------------------------------------------------------------
# --check mode: verify the ML packages import and the model is present,
# without loading anything.
# ---------------------------------------------------------------------------

def check():
    """Return (ok, missing, detail, diagnostics): ok when torch +
    transformers (>= 4.41.2) + StableDiffusionPipeline actually import
    AND the model folder is ready.

    v0.2.32 — the engine verdict and the model verdict are SEPARATE
    (diagnostics["engine_ok"] / diagnostics["model_ready"]): the old
    check conflated them, so a missing model looked like a broken
    engine — setup ran pip install / repair (no-ops for a missing
    model), threw, and the model-download manager never started, so
    the download could never resume (DOWNLOADS (0) forever). A missing
    model is now a downloading state, never an engine failure.

    v0.2.29: the old check only imported torch and diffusers — both
    import fine with transformers missing entirely, because diffusers
    imports transformers LAZILY, only when StableDiffusionPipeline is
    first accessed. So setup reported "ready" on a machine with no
    transformers at all, and the first draw failed with diffusers' raw
    "requires transformers>=4.41.2 ... install it with pip" error.
    The check now performs the exact import the generation path
    performs, so a broken environment is caught (and repaired) at
    setup time instead of at draw time. `transformers` is NOT a hard
    dependency of diffusers — `pip install diffusers` never installs
    it (it only appears under diffusers' test/dev extras), so the app
    installs it explicitly (see image-model.ts).

    The diagnostics always carry the transformers evidence
    (diagnose_transformers): __file__, __version__, sys.path order,
    dist-info versions, and the shadowing verdict — the repair is
    driven by that evidence, never by guessing."""
    diagnostics = diagnose_transformers()
    diagnostics["engine_ok"] = False
    diagnostics["model_ready"] = False
    try:
        import torch  # noqa: F401
    except Exception:
        return False, ["torch"], "The picture engine (torch) is not installed yet.", diagnostics
    if not diagnostics["importable"]:
        return False, ["transformers"], "The picture engine (transformers) is not installed yet.", diagnostics
    installed = diagnostics["version"] or ""
    if _version_tuple(installed) < (4, 41, 2):
        return False, ["transformers"], (
            "The picture engine needs transformers 4.41.2 or newer "
            "(installed: %s)." % (installed or "unknown")
        ), diagnostics
    try:
        # The exact import generation performs. Raises diffusers' own
        # version-gate error when transformers is missing or too old —
        # sanitize it: the detail must never carry a pip instruction.
        from diffusers import StableDiffusionPipeline  # noqa: F401
    except Exception as exc:
        detail = sanitize_error_message(str(exc))
        if not detail:
            detail = "The picture engine (StableDiffusionPipeline) could not be loaded."
        return False, ["transformers"], detail, diagnostics
    diagnostics["engine_ok"] = True
    if not model_ready():
        return False, ["model"], "The picture model (Stable Diffusion 1.5) is not downloaded yet.", diagnostics
    diagnostics["model_ready"] = True
    return True, [], "Picture engine ready.", diagnostics


def _error(message):
    print(json.dumps({"type": "error", "message": message}), flush=True)


# ---------------------------------------------------------------------------
# Generation (lazy imports: torch + diffusers only load here).
# ---------------------------------------------------------------------------

def _load_pipeline():
    """Load (once) and return the Stable Diffusion pipeline."""
    global _pipeline
    if _pipeline is not None:
        return _pipeline
    import torch
    from diffusers import StableDiffusionPipeline

    use_cuda = torch.cuda.is_available()
    dtype = torch.float16 if use_cuda else torch.float32
    log("Loading picture model from %s (cuda=%s)" % (model_dir(), use_cuda))
    try:
        pipe = StableDiffusionPipeline.from_pretrained(
            model_dir(),
            torch_dtype=dtype,
            safety_checker=None,
            requires_safety_checker=False,
        )
    except Exception as exc:
        # v0.2.33 — the image processor (CLIPImageProcessor) is only
        # used by img2img / inpainting and the disabled safety checker,
        # never by text-to-image: a missing preprocessor_config.json
        # must never block a draw. Verified against the diffusers
        # 0.35.1 source (pipeline_utils.py, load_module): a component
        # passed as None is skipped entirely. Retry without it; any
        # other load failure is re-raised unchanged.
        if not is_missing_image_processor_error(str(exc)):
            raise
        log("Image processor settings are missing — loading the pipeline without the image processor (text-to-image never uses it).")
        pipe = StableDiffusionPipeline.from_pretrained(
            model_dir(),
            torch_dtype=dtype,
            safety_checker=None,
            requires_safety_checker=False,
            feature_extractor=None,
        )
    # Keep peak VRAM down on a 12 GB card (the chat model is unloaded
    # first, but the pipeline itself still peaks near 4 GB).
    try:
        pipe.enable_attention_slicing()
    except Exception:
        pass
    try:
        pipe.enable_vae_slicing()
    except Exception:
        pass
    if use_cuda:
        pipe = pipe.to("cuda")
    _pipeline = pipe
    return _pipeline


def release_pipeline():
    """Drop the loaded pipeline and free its video memory (v0.2.35).

    After a draw the chat model must load back onto the 12 GB card,
    and it cannot while this ~4 GB pipeline is still resident — on
    2026-12-01 the very next chat turn failed with "couldn't be
    reached" for exactly this reason. The sidecar process stays
    alive; the next generate reloads the pipeline lazily. Never
    raises: a release that cannot free the memory is logged, not
    fatal — the caller retries the chat-model load anyway."""
    global _pipeline
    _pipeline = None
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        # No torch, or CUDA is gone — the pipeline reference is
        # already dropped, which is the part that matters.
        pass
    gc.collect()
    log("Released the picture pipeline.")


def generate(prompt, out_path, width=DEFAULT_WIDTH, height=DEFAULT_HEIGHT,
             steps=DEFAULT_STEPS, seed=None):
    """Draw one picture and save it as a PNG. Returns the output path."""
    import torch

    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("Give a description of the picture to draw.")
    width = int(width or DEFAULT_WIDTH)
    height = int(height or DEFAULT_HEIGHT)
    steps = int(steps or DEFAULT_STEPS)
    # Keep sizes sane: the model was trained at 512x512; 768 is the
    # largest that still fits comfortably on a 12 GB card.
    width = max(256, min(768, width))
    height = max(256, min(768, height))
    steps = max(5, min(50, steps))
    pipe = _load_pipeline()
    generator = None
    if seed is not None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
        generator = torch.Generator(device=device).manual_seed(int(seed))
    log("Drawing %dx%d in %d steps: %s" % (width, height, steps, prompt[:80]))
    result = pipe(
        prompt.strip(),
        height=height,
        width=width,
        num_inference_steps=steps,
        guidance_scale=DEFAULT_GUIDANCE,
        generator=generator,
    )
    image = result.images[0]
    out_dir = os.path.dirname(os.path.abspath(out_path))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    image.save(out_path, format="PNG")
    log("Saved picture to %s" % out_path)
    return out_path


# ---------------------------------------------------------------------------
# Stdio JSON loop.
# ---------------------------------------------------------------------------

def _handle(message):
    kind = message.get("type")
    if kind == "ping":
        cuda = False
        try:
            import torch

            cuda = bool(torch.cuda.is_available())
        except Exception:
            cuda = False
        return {"type": "pong", "ready": True, "cuda": cuda}
    if kind == "check":
        ok, _missing, detail, diagnostics = check()
        if ok:
            return {"type": "check-result", "ok": True, "detail": detail, "diagnostics": diagnostics}
        return {
            "type": "error",
            "message": detail,
            "engine_ok": diagnostics.get("engine_ok", False),
            "model_ready": diagnostics.get("model_ready", False),
            "diagnostics": diagnostics,
        }
    if kind == "generate":
        if not model_ready():
            return {"type": "error",
                    "message": "The picture model (Stable Diffusion 1.5) is not downloaded yet."}
        try:
            out_path = generate(
                message.get("prompt", ""),
                message.get("outPath", ""),
                message.get("width", DEFAULT_WIDTH),
                message.get("height", DEFAULT_HEIGHT),
                message.get("steps", DEFAULT_STEPS),
                message.get("seed"),
            )
        except Exception as exc:  # noqa: BLE001 - surfaced as protocol error
            text = sanitize_error_message(str(exc))
            if "out of memory" in text.lower() or "cuda" in text.lower() and "memory" in text.lower():
                return {"type": "error",
                        "message": "There was not enough video memory to draw the picture. Close other programs that use the graphics card and try again."}
            if not text:
                text = "The picture engine failed without a reason."
            return {"type": "error", "message": "Could not draw the picture: %s" % text}
        return {"type": "generated", "imagePath": out_path}
    if kind == "release":
        release_pipeline()
        return {"type": "released"}
    if kind == "shutdown":
        return {"type": "bye"}
    return {"type": "error", "message": "Unknown request: %s" % (kind,)}


def run_loop():
    """Read JSON lines from stdin, write one JSON line per request."""
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except Exception:
            _error("That request was not valid JSON.")
            continue
        try:
            reply = _handle(message)
        except Exception as exc:  # noqa: BLE001 - never kill the loop
            _error("Picture engine error: %s" % (exc,))
            continue
        print(json.dumps(reply), flush=True)
        if message.get("type") == "shutdown":
            return 0
    return 0


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    if "--check" in argv:
        ok, _missing, detail, diagnostics = check()
        if ok:
            print(json.dumps({"ok": True, "engineOk": True, "modelReady": True, "diagnostics": diagnostics}))
            return 0
        print(json.dumps({
            "ok": False,
            "engineOk": bool(diagnostics.get("engine_ok", False)),
            "modelReady": bool(diagnostics.get("model_ready", False)),
            "error": detail,
            "diagnostics": diagnostics,
        }))
        return 1

    log("Image sidecar started (pid %s)" % os.getpid())
    try:
        return run_loop()
    finally:
        log("Image sidecar exiting")


if __name__ == "__main__":
    sys.exit(main())
