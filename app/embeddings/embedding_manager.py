import json
import os
from threading import Lock
from pydantic_core import from_json
from app.llm.ollama_client import ModelUnavailable

import numpy as np

from functools import lru_cache


_model_lock = Lock()


@lru_cache(maxsize=1)
def _model():
    # Keep heavy imports and model loading out of API/test startup.
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(
        "sentence-transformers/all-MiniLM-L6-v2",
        local_files_only=os.environ.get("ATHENA_MODEL_DOWNLOADS", "0") != "1",
    )


class EmbeddingManager:

    def __init__(self):

        self.model = None

    def create_embedding(self, text):

        if self.model is None:
            try:
                with _model_lock:
                    self.model = _model()
            except OSError as exc:
                raise ModelUnavailable(
                    "Memory search needs MiniLM. Finish model setup and try again."
                ) from exc
        embedding = self.model.encode(
            text,
            normalize_embeddings=True
        )

        return embedding.tolist()

    def serialize(self, embedding):

        return json.dumps(embedding)

    def deserialize(self, embedding):

        return from_json(embedding)

    def similarity(self, embedding1, embedding2):

        vector1 = np.array(
            embedding1,
            dtype=np.float32
        )

        vector2 = np.array(
            embedding2,
            dtype=np.float32
        )

        return float(
            np.dot(vector1, vector2)
        )
