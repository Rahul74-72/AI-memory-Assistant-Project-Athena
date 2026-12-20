import io
import wave
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app import media
from app.api import app
from app.auth_routes import get_current_user


def wav(seconds=1, sample=b"\x00\x00"):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(16000)
        file.writeframes(sample * (seconds * 16000))
    return buffer.getvalue()


def test_silence_and_limits(monkeypatch):
    model = Mock(side_effect=AssertionError("should not run"))
    monkeypatch.setattr(media, "speech_model", model)
    assert media.transcribe(wav())["text"] == ""
    with pytest.raises(ValueError, match="90 seconds"):
        media.transcribe(wav(91))
    with pytest.raises(ValueError, match="8 MB"):
        media.transcribe(b"x" * (media.MAX_UPLOAD + 1))
    model.assert_not_called()


@pytest.mark.parametrize("lang,expected", [("auto", None), ("en", "en"), ("hi", "hi")])
def test_language_and_vocabulary(monkeypatch, lang, expected):
    fake = Mock()
    fake.transcribe.return_value = ([SimpleNamespace(text=" test ")], SimpleNamespace(language="en"))
    monkeypatch.setattr(media, "speech_model", lambda: fake)
    assert media.transcribe(wav(sample=b"\x00\x13"),lang," Jaipur ")["text"] == "test"
    opts = fake.transcribe.call_args.kwargs
    assert opts["language"] == expected and opts["hotwords"] == "Jaipur"
    assert opts["task"] == "transcribe" and opts["vad_filter"]


def test_gpu_error_retries_on_cpu(monkeypatch):
    gpu, cpu = Mock(), Mock()
    gpu.transcribe.side_effect = RuntimeError("GPU busy")
    cpu.transcribe.return_value = ([SimpleNamespace(text="hello")], SimpleNamespace(language="en"))
    monkeypatch.setattr(media, "_device", "cuda")
    monkeypatch.setattr(media, "speech_model", lambda force_cpu=False: cpu if force_cpu else gpu)
    assert media.transcribe(wav(sample=b"\x00\x20"))["text"] == "hello"
    cpu.transcribe.assert_called_once()


def test_voice_access_and_form_limits():
    client = TestClient(app)
    files = {"file": ("speech.wav", wav(), "audio/wav")}
    assert client.post("/voice/prepare").status_code == 401
    assert client.post("/voice/transcribe", files=files).status_code == 401
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=42)
    try:
        for data in [{"language": "invalid"}, {"hints": "x" * 161}]:
            assert client.post("/voice/transcribe", data=data, files=files).status_code == 422
        assert client.post("/voice/transcribe", files=files).json()["text"] == ""
    finally:
        app.dependency_overrides.pop(get_current_user, None)
