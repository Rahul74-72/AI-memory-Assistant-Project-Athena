"""Explicit one-time downloads. Run from the project virtual environment."""
import subprocess
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))

def main():
    import shutil
    import time
    from dotenv import load_dotenv
    load_dotenv(ROOT / ".env")
    os.environ["ATHENA_MODEL_DOWNLOADS"] = "1"
    failed = []

    def step(label, fn):
        print(f"Preparing {label}...", flush=True)
        try:
            fn()
        except Exception as exc:
            failed.append(label)
            print(f"{label} failed: {exc}", file=sys.stderr, flush=True)
        else:
            print(f"{label} ready.", flush=True)

    def pull(name):
        for attempt in range(3):
            result = subprocess.run(["ollama", "pull", name])
            if result.returncode == 0:
                return
            if attempt < 2:
                time.sleep(5 * (attempt + 1))
        result.check_returncode()

    def chat():
        pull("llama3.2:3b")
        subprocess.run(["ollama", "create", "athena-local", "-f",
                        str(ROOT / "models" / "Modelfile")], check=True)

    def memory():
        from app.embeddings.embedding_manager import EmbeddingManager
        EmbeddingManager().create_embedding("Model setup")

    def speech():
        from app.media import speech_model
        speech_model()

    if shutil.which("ollama"):
        step("chat", chat)
        step("vision", lambda: pull("moondream"))
    else:
        print("Install Ollama and run setup again for chat and vision.", file=sys.stderr)
        failed.extend(["chat", "vision"])
    step("memory", memory)
    step("voice", speech)
    if failed:
        raise SystemExit("Incomplete setup: " + ", ".join(failed))
    print("Chat, vision, embeddings and local speech models are installed.")


if __name__ == "__main__":
    main()
