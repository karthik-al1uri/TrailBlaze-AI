"""Embedded (synthetic) review text must not reach the index or the model (CR-06)."""
from langchain_community.vectorstores import FAISS
from langchain_core.embeddings import DeterministicFakeEmbedding

from ai.rag import rebuild_index
from backend.app.services import ai_service

TEMPLATE = "Took the family here and everyone loved it"
TRAIL = {
    "trail_id": "t1", "name": "Mesa Trail", "difficulty": "easy", "length_miles": 3.9,
    "elevation_gain_ft": 700, "manager": "City of Boulder", "region": "Front Range",
    "source": "COTREX", "hiking": True, "bike": False, "dogs": "yes", "surface": "dirt",
    "reviews": [{"text": TEMPLATE, "source": "synthetic", "rating": 5},
                {"text": "Crowded on weekends", "source": "synthetic", "rating": 3}, "Plain string review"],
}


def _no_review_text(text):
    assert TEMPLATE not in text and "Crowded" not in text and "Plain string" not in text
    assert "User reviews" not in text


def test_rebuild_text_has_no_review_text():
    text = rebuild_index._trail_to_text(TRAIL)
    _no_review_text(text)
    assert "Mesa Trail" in text and "700ft elevation" in text


def test_rebuild_document_embedded_with_fake_embeddings_has_no_review_text():
    doc = rebuild_index._trail_to_document(TRAIL)
    idx = FAISS.from_documents([doc], DeterministicFakeEmbedding(size=16))
    for stored in idx.docstore._dict.values():
        _no_review_text(stored.page_content)
        _no_review_text(str(stored.metadata))


def test_runtime_index_builder_has_no_review_text():
    _no_review_text(ai_service._trail_to_text(TRAIL))
    _no_review_text(ai_service._trail_to_document(TRAIL).page_content)


def test_chunker_has_no_review_text():
    from data_engineering.cleaning_chunking.chunker import trail_to_text
    _no_review_text(trail_to_text(TRAIL))
