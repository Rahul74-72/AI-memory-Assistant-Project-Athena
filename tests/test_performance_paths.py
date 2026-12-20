from datetime import datetime
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import requests
from fastapi.testclient import TestClient
from sqlalchemy import event

from app import model_status
from app.api import app
from app.memory.memory_store import MemoryStore
from app.workspace_routes import memories


@pytest.fixture
def store(isolated_api_db):
    instance = MemoryStore(42)
    instance.session.close()
    instance.session = isolated_api_db()
    instance.embedding_manager.create_embedding = Mock(return_value=[1.0, 0.0])
    try:
        yield instance
    finally:
        instance.close()


def test_empty_index_does_not_load_model(store):
    assert store.semantic_search("hello") == []
    assert store.search_historical_memories(
        "hello", datetime(2025, 1, 1), datetime(2025, 2, 1)
    ) == []
    store.embedding_manager.create_embedding.assert_not_called()


@pytest.mark.parametrize("relation", ["likes", "lives_in"])
def test_duplicate_reuses_vector_and_repairs_missing(store, relation):
    def save():
        return store.save_memory("User", relation, "Jaipur", "test")

    assert save()["action"] == "created"
    row = save()
    assert row["action"] == "duplicate"
    assert store.embedding_manager.create_embedding.call_count == 1
    row["memory"].embedding = None
    store.session.commit()
    assert save()["memory"].embedding
    assert store.embedding_manager.create_embedding.call_count == 2


def test_list_does_not_fetch_vectors(store):
    store.save_memory("User", "likes", "Python", "test")
    statements = []
    def capture(conn, cursor, statement, *args):
        statements.append(statement.lower())
    event.listen(store.session.connection(), "before_cursor_execute", capture)
    result = memories(SimpleNamespace(id=42), store.session, False, 0, 100)
    assert result[0]["value"] == "Python"
    assert len(statements) == 1 and "embedding" not in statements[0]


def test_status_private():
    assert TestClient(app).get("/models/status").status_code == 401


def test_ollama_down_preserves_independent_capabilities(monkeypatch):
    monkeypatch.setattr(requests.Session, "get", Mock(side_effect=requests.ConnectionError))
    monkeypatch.setattr(model_status, "cached", lambda repo, files: "MiniLM" in repo)
    assert model_status.inventory() == dict(ollama=False, chat=False, memory=True,
                                            voice=False, vision=False)


def test_model_tag_detection(monkeypatch):
    result = Mock()
    result.json.return_value = {"models": [{"name": "athena-local:latest"}]}
    monkeypatch.setattr(requests.Session, "get", Mock(return_value=result))
    monkeypatch.setattr(model_status, "CHAT_MODEL", "athena-local")
    monkeypatch.setattr(model_status, "cached", lambda repo, files: False)
    status = model_status.inventory()
    assert status["ollama"] and status["chat"] and not status["vision"]
