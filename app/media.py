"""Decode uploads as data, strip image metadata, and transcribe locally."""
import io
import os
import threading
import warnings
import logging
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError
from app.settings import MAX_UPLOAD, WHISPER_MODEL

Image.MAX_IMAGE_PIXELS = 16_000_000
_speech_gate = threading.BoundedSemaphore(1)


def clean_image(data):
    if not data or len(data) > MAX_UPLOAD:
        raise ValueError("Upload a nonempty image smaller than 8 MB.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as picture:
                if picture.format not in {"JPEG", "PNG", "WEBP"}:
                    raise ValueError("Only JPEG, PNG and WebP images are supported.")
                picture.load()
                picture = ImageOps.exif_transpose(picture).convert("RGB")
                picture.thumbnail((1600, 1600))
                output = io.BytesIO()
                picture.save(output, "JPEG", quality=85)
                return output.getvalue()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ValueError("Invalid or oversized image.") from exc


_load_lock = threading.RLock()
_model = None
_device = None
_dlls = []
_log = logging.getLogger(__name__)


def _gpu_available():
    import ctranslate2
    if os.getenv("ATHENA_VOICE_DEVICE", "auto") == "cpu":
        return False
    try:
        if not ctranslate2.get_cuda_device_count():
            return False
        if os.name == "nt" and not _dlls:
            # Reuse the local CUDA runtime without changing system PATH.
            import ctypes
            root = Path(os.environ["LOCALAPPDATA"]) / "Programs/Ollama/lib/ollama/cuda_v12"
            if root.is_dir():
                libs = [ctypes.WinDLL(str(root / dll)) for dll in
                        ("cudart64_12.dll", "cublasLt64_12.dll", "cublas64_12.dll")]
                _dlls.extend(libs)
            else:
                return False
        return True
    except (KeyError, OSError, RuntimeError):
        return False


def speech_model(force_cpu=False):
    global _model, _device
    with _load_lock:
        if _model is not None and (not force_cpu or _device == "cpu"):
            return _model
        from faster_whisper import WhisperModel
        offline = os.environ.get("ATHENA_MODEL_DOWNLOADS", "0") != "1"
        name = WHISPER_MODEL
        if offline and name == "small":
            from app.model_status import voice_cached
            if not voice_cached(name) and voice_cached("tiny"):
                name = "tiny"
        if not force_cpu and _gpu_available():
            try:
                _model = WhisperModel(name, device="cuda", compute_type="float16",
                                      local_files_only=offline)
                _device = "cuda"
                return _model
            except (RuntimeError, ValueError, OSError):
                _log.warning("GPU voice initialization failed, using CPU.")
        _model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=4,
                              local_files_only=offline)
        _device = "cpu"
        return _model


def _recognize(audio, language, hints):
    def decode(model):
        segments, info = model.transcribe(
            audio, language=language, task="transcribe", hotwords=hints or None,
            beam_size=3 if _device == "cuda" else 1, temperature=0,
            condition_on_previous_text=False, vad_filter=True,
            vad_parameters=dict(min_silence_duration_ms=500, speech_pad_ms=250),
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        return {"text": text, "language": info.language if text else None}

    model = speech_model()
    try:
        return decode(model)
    except (RuntimeError, OSError):
        if _device != "cuda":
            raise
        _log.warning("Voice GPU unavailable, retrying on CPU.")
        return decode(speech_model(force_cpu=True))


_warmed = threading.Event()


def warm_voice():
    # Load once without touching a microphone or sending audio over the network.
    if _warmed.is_set():
        return
    with _load_lock:
        if _warmed.is_set():
            return
        try:
            import numpy as np
            model = speech_model()
            if _device == "cuda":
                segments, _ = model.transcribe(np.zeros(16000, dtype=np.float32),
                                               language="en", beam_size=1,
                                               max_new_tokens=3, temperature=0)
                list(segments)
            _warmed.set()
        except Exception:
            _log.warning("Voice warm-up failed. Will retry when audio arrives.")


def transcribe(data, language="auto", hints=""):
    if language not in ("auto", "en", "hi"):
        raise ValueError("Choose Auto, English or Hindi.")
    if len(hints) > 160:
        raise ValueError("Keep spelling hints under 161 characters.")
    if not data or len(data) > MAX_UPLOAD:
        raise ValueError("Audio must be nonempty and smaller than 8 MB.")
    if not _speech_gate.acquire(blocking=False):
        raise RuntimeError("Speech recognition is busy. Try again shortly.")
    try:
        import av
        import numpy as np
        from itertools import chain
        samples = []
        total = 0
        with av.open(io.BytesIO(data)) as container:
            if not container.streams.audio:
                raise ValueError("The file contains no audio.")
            resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            for frame in chain(container.decode(audio=0), [None]):
                for converted in resampler.resample(frame):
                    total += converted.samples
                    if total > 16000 * 90:
                        raise ValueError("Audio is limited to 90 seconds.")
                    samples.append(converted.to_ndarray().ravel())
        if not samples:
            raise ValueError("No speech audio found.")
        audio = np.concatenate(samples).astype(np.float32) / 32768
        peak = float(np.max(np.abs(audio)))
        if peak < 0.001:
            return {"text": "", "language": None}
        if peak < 0.15:
            audio *= min(8, 0.3 / peak)
        return _recognize(audio, None if language == "auto" else language, hints.strip())
    except ValueError:
        raise
    except Exception as exc:
        raise RuntimeError("Transcription failed. Check the audio and local Whisper model.") from exc
    finally:
        _speech_gate.release()
