"""Tests for place-aware retrieval (real FAISS, fake embeddings, no network)."""
from unittest.mock import patch

from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from ai.rag.retriever import retrieve_near
from ai.langgraph.agents import vector_agent

LEADVILLE = (39.2508, -106.2925)


def _doc(tid, lat, lng, source="COTREX"):
    return Document(
        page_content=f"trail {tid} hike",
        metadata={"trail_id": tid, "name": tid, "lat": lat, "lng": lng, "source": source},
    )


def _index(docs):
    return FAISS.from_documents(docs, DeterministicFakeEmbedding(size=1536))


def test_only_nearby_returned_with_distance():
    idx = _index([
        _doc("a", 39.26, -106.30),   # ~1 mi
        _doc("b", 39.40, -106.30),   # ~10 mi
        _doc("c", 39.55, -106.04),   # ~25+ mi? far enough
        _doc("far", 37.0, -107.0),
        _doc("nocoords", None, None),
    ])
    out = retrieve_near(idx, "hike", LEADVILLE, radius_mi=15, top_k=5)
    ids = {d.metadata["trail_id"] for d in out}
    assert ids == {"a", "b"}
    assert all(d.metadata["distance_from_place_mi"] <= 15 for d in out)
    assert out[0].metadata["place_radius_mi"] == 15


def test_widening():
    idx = _index([_doc("mid", 39.65, -106.29), _doc("far", 37.0, -107.0)])  # ~28 mi
    out = retrieve_near(idx, "hike", LEADVILLE, radius_mi=25)
    assert [d.metadata["trail_id"] for d in out] == ["mid"]
    assert out[0].metadata["place_radius_mi"] == 50


def test_none_nearby_returns_empty():
    idx = _index([_doc("far", 37.0, -107.0)])
    assert retrieve_near(idx, "hike", LEADVILLE) == []


def test_source_filter_applied():
    idx = _index([_doc("a", 39.26, -106.30, "NPS"), _doc("b", 39.27, -106.30, "COTREX")])
    out = retrieve_near(idx, "hike", LEADVILLE, filters={"source_filter": ["NPS"]})
    assert [d.metadata["trail_id"] for d in out] == ["a"]


def test_vector_agent_no_place_unchanged():
    state = {"user_query": "easy hikes with views", "source_filter": None, "region_filter": None}
    with patch("ai.rag.retriever.retrieve_context", return_value=[_doc("x", 1, 1)]) as rc, \
            patch("ai.rag.retriever.retrieve_near") as rn:
        out = vector_agent(state, object())
    rn.assert_not_called()
    rc.assert_called_once()
    assert "place_name" not in out
    assert out["trail_context"].startswith("Trail 1")


def test_vector_agent_place_path():
    state = {"user_query": "trails near Leadville", "source_filter": None, "region_filter": None}
    with patch("ai.rag.retriever.retrieve_near",
               return_value=[_doc("x", 39.2, -106.3)]) as rn:
        rn.return_value[0].metadata["place_radius_mi"] = 25
        out = vector_agent(state, object())
    assert out["place_name"] == "leadville"
    assert out["place_no_nearby"] is False
    assert "within 25 miles of Leadville" in out["trail_context"]


def test_vector_agent_place_no_nearby_falls_back():
    state = {"user_query": "trails near Leadville", "source_filter": None, "region_filter": None}
    with patch("ai.rag.retriever.retrieve_near", return_value=[]), \
            patch("ai.rag.retriever.retrieve_context", return_value=[_doc("x", 1, 1)]):
        out = vector_agent(state, object())
    assert out["place_no_nearby"] is True


def test_query_text_used_unstripped_and_score_direction():
    """Docs whose text matches the full query (incl. place words) rank first."""
    emb = DeterministicFakeEmbedding(size=1536)
    target = "easy hikes near Boulder with views"
    docs = [
        Document(page_content=target, metadata={"trail_id": "match", "name": "m", "lat": 39.26, "lng": -106.30}),
        Document(page_content="haul road gravel", metadata={"trail_id": "other", "name": "o", "lat": 39.25, "lng": -106.29}),
    ]
    idx = FAISS.from_documents(docs, emb)
    # 'other' is closer, but 'match' is an exact embedding hit; relevance dominates
    out = retrieve_near(idx, target, LEADVILLE, top_k=2, place_name="Leadville")
    assert out[0].metadata["trail_id"] == "match"
    assert out[0].metadata["place_name"] == "Leadville"


def test_format_context_states_distance_from_place():
    from ai.rag.retriever import format_context
    d = _doc("x", 1, 1)
    d.metadata.update(distance_from_place_mi=9.2, place_name="Boulder", location="Southern Colorado")
    assert "9.2 mi from Boulder (Southern Colorado)" in format_context([d])
