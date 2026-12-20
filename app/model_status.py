"""Inspect local model installations without starting inference or downloading."""
from pathlib import Path

import requests

from app.settings import CHAT_MODEL, OLLAMA_HOST, VISION_MODEL, WHISPER_MODEL


def cached(repo, files):
    from huggingface_hub import try_to_load_from_cache
    try:
        return all(isinstance(try_to_load_from_cache(repo, name), str) for name in files)
    except (ValueError, OSError):
        return False


def voice_cached(name):
    files = ["model.bin", "config.json", "tokenizer.json"]
    speech = Path(name)
    return (all((speech / item).is_file() for item in files) if speech.is_dir()
            else cached(f"Systran/faster-whisper-{name}", files))


def inventory():
    online = False
    names = set()
    try:
        with requests.Session() as client:
            client.trust_env = False
            response = client.get(f"{OLLAMA_HOST}/api/tags", timeout=(0.8, 1.5))
            response.raise_for_status()
            names = {item["name"] for item in response.json()["models"]}
            online = True
    except (requests.RequestException, ValueError, KeyError, TypeError):
        pass

    def installed(model):
        return model in names or model + ":latest" in names

    memory = cached("sentence-transformers/all-MiniLM-L6-v2",
                    ["model.safetensors", "config.json", "tokenizer.json", "1_Pooling/config.json"])
    voice = voice_cached(WHISPER_MODEL) or (WHISPER_MODEL == "small" and voice_cached("tiny"))
    return {"ollama": online, "chat": installed(CHAT_MODEL),
            "vision": installed(VISION_MODEL), "memory": memory, "voice": voice}
