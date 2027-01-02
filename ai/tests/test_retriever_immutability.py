"""Retrieval must never mutate the shared FAISS docstore documents (CR-03)."""
from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from ai.langgraph.prompt import format_context_compact
from ai.rag.retriever import (FALLBACK_NOTE, docs_for_ids, format_context,
                              retrieve_context, retrieve_near)

CENTER = (39.2508, -106.2925)


def _store():
    docs = [
        Document(page_content=f"trail {i} hike", metadata={
            "trail_id": f"t{i}", "name": f"T{i}", "lat": 39.25 + i * 0.01, "lng": -106.29,
            "source": "COTREX", "region": "Front Range"})
        for i in range(5)
    ]
    return FAISS.from_documents(docs, DeterministicFakeEmbedding(size=32))


def _snapshot(store):
    return {k: (d.page_content, dict(d.metadata)) for k, d in store.docstore._dict.items()}


def test_place_query_does_not_leak_into_plain_query():
    store = _store()
    near = retrieve_near(store, "hike", CENTER, place_name="Leadville")
    assert near and all(d.metadata["place_name"] == "Leadville" for d in near)
    plain = retrieve_context(store, "hike", top_k=5)
    assert plain
    for d in plain:
        assert "place_name" not in d.metadata
        assert "distance_from_place_mi" not in d.metadata
        assert "place_radius_mi" not in d.metadata


def test_fallback_twice_does_not_grow_page_content():
    store = _store()
    before = _snapshot(store)
    first = retrieve_context(store, "hike", top_k=3, source_filter=["NPS"])
    second = retrieve_context(store, "hike", top_k=3, source_filter=["NPS"])
    assert first[0].metadata.get("filter_fallback") is True
    assert FALLBACK_NOTE in format_context(first)
    assert FALLBACK_NOTE in format_context_compact(first)
    assert FALLBACK_NOTE not in second[0].page_content
    assert second[0].page_content == first[0].page_content
    assert _snapshot(store) == before


def test_stored_docs_unchanged_after_queries():
    store = _store()
    before = _snapshot(store)
    retrieve_near(store, "hike", CENTER, place_name="Leadville")
    retrieve_context(store, "hike", top_k=3)
    retrieve_context(store, "hike", top_k=3, region_filter="Nowhere")
    retrieve_context(store, "hike", top_k=3, location_managers=["X"])
    for d in docs_for_ids(store, ["t0", "t1"]):
        d.metadata["x"] = 1
        d.page_content += "!"
    assert _snapshot(store) == before


def test_returned_docs_are_copies():
    store = _store()
    stored = set(map(id, store.docstore._dict.values()))
    for d in retrieve_context(store, "hike", top_k=3) + retrieve_near(store, "hike", CENTER):
        assert id(d) not in stored
