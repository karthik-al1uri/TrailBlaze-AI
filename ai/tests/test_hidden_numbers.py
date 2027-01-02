"""Low-confidence trails in the chat path: the model is told length, elevation and time are not
reliable and never gets the numbers (facts, index text, compact context), and the post-check does not
put a hidden number back. No model calls."""

import os

import pytest
from langchain_core.documents import Document

from ai.langgraph import context as ctx
from ai.langgraph.postcheck import check_answer
from ai.langgraph.prompt import format_context_compact
from ai.rag.retriever import format_context, mask_hidden_docs, strip_hidden_numbers
from ai.services import trail_facts

DRY = Document(
    page_content="DRY SAINT VRAIN moderate Northern Colorado Arapaho & Roosevelt NF dirt 0.1mi 20ft elevation hiking",
    metadata={"trail_id": "osm:dry", "name": "DRY SAINT VRAIN", "location": "Northern Colorado", "difficulty": "moderate",
              "distance_miles": 0.1, "elevation_gain_ft": 20, "source": "osm", "manager": "Arapaho & Roosevelt NF"})
FINE = Document(page_content="Fine Ridge Trail easy 2.5mi 300ft elevation hiking",
                metadata={"trail_id": "osm:fine", "name": "Fine Ridge Trail", "location": "Boulder", "difficulty": "easy",
                          "distance_miles": 2.5, "elevation_gain_ft": 300, "source": "osm"})
HIDDEN = {"hidden_fields": ["length", "elevation", "time"], "mapped_miles": 0.1, "listed_miles": 0.1,
          "time_min": 3, "elevation_gain_ft": 20}


def test_chat_fact_has_the_marker_and_not_the_numbers():
    fact = ctx.trail_fact(DRY, HIDDEN)
    text = ctx.format_fact(fact, 1)
    assert "Length: not reliable for this trail" in text
    assert "Elevation gain: not reliable for this trail" in text
    assert "Time: not reliable for this trail" in text
    assert "0.1" not in text and "20" not in text and "3 min" not in text
    assert fact["miles"] is None and fact["hidden_fields"] == ["elevation", "length", "time"]


def test_index_text_tokens_are_stripped_for_hidden_trails():
    assert strip_hidden_numbers(DRY.page_content, ["length", "elevation"]) == \
        "DRY SAINT VRAIN moderate Northern Colorado Arapaho & Roosevelt NF dirt hiking"
    assert strip_hidden_numbers(DRY.page_content, ["length"]).count("20ft elevation") == 1
    assert strip_hidden_numbers(FINE.page_content, []) == FINE.page_content


def test_masked_docs_leave_the_index_docs_and_other_trails_alone():
    masked = mask_hidden_docs([DRY, FINE], {"osm:dry": ["length", "elevation", "time"]})
    assert masked[1] is FINE
    assert masked[0].metadata["distance_miles"] is None and masked[0].metadata["elevation_gain_ft"] is None
    assert "0.1mi" not in masked[0].page_content
    assert DRY.metadata["distance_miles"] == 0.1 and "0.1mi" in DRY.page_content  # the index doc is unchanged


def test_compact_and_long_context_show_the_marker_not_the_numbers():
    masked = mask_hidden_docs([DRY, FINE], {"osm:dry": ["length", "elevation", "time"]})
    for text in (format_context_compact(masked), format_context(masked)):
        dry, fine = text.split("Trail 2:")
        assert "Distance: not reliable for this trail" in dry
        assert "Elevation Gain: not reliable for this trail" in dry
        assert "0.1" not in dry and "20" not in dry
        assert "2.5 miles" in fine and "300 ft" in fine


def test_postcheck_does_not_reinsert_a_hidden_number_and_removes_a_stated_one():
    fact = ctx.trail_fact(DRY, HIDDEN)
    text = ("**DRY SAINT VRAIN** is a 4 mile loop with 900 ft of elevation gain.\n"
            "It is a moderate hike near Lyons.")
    out, report = check_answer(text, [fact])
    assert "0.1" not in out and "4 mile" not in out and "900" not in out
    assert "moderate hike near Lyons" in out
    assert report["number_fixes"] >= 1 and any("removed" in d for d in report["fix_details"])
    assert not any("->" in d for d in report["fix_details"])  # never "corrected" to the hidden number


def test_postcheck_still_fixes_a_visible_number():
    fact = ctx.trail_fact(FINE, {})
    out, _ = check_answer("**Fine Ridge Trail** is 9 miles long.", [fact])
    assert "2.5 miles" in out


def test_trail_refs_carry_hidden_fields():
    from ai.langgraph.agents import finalize_answer
    fact = ctx.trail_fact(DRY, HIDDEN)
    out = finalize_answer({"trail_facts": [fact], "known_trails": []}, "Try **DRY SAINT VRAIN** near Lyons.")
    (ref,) = out["trail_refs"]
    assert ref["length_miles"] is None and ref["hidden_fields"] == ["elevation", "length", "time"]


def test_mongo_provider_uses_effective_hidden_and_withholds_the_numbers(monkeypatch):
    from pymongo import MongoClient
    name = os.environ.get("TEST_MONGO_DB_NAME") or "trailblaze_h49_int_test"
    monkeypatch.setenv("MONGO_DB_NAME", name)
    monkeypatch.setenv("MONGO_URI", "mongodb://127.0.0.1:27017")
    monkeypatch.delenv("NPS_API_KEY", raising=False)
    trail_facts.reset_client()
    raw = MongoClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)[name]
    ids = ["osm:hid-prov-lc", "osm:hid-prov-ok"]
    try:
        for c in ("trails", "trail_metrics"):
            raw[c].delete_many({"trail_id": {"$in": ids}})
        raw.trails.insert_many([{"trail_id": i, "name": i, "length_miles": 2.0, "source": "OSM"} for i in ids])
        raw.trail_metrics.insert_many([
            {"trail_id": ids[0], "length_mi": 0.1, "mapped_length_mi": 0.1, "est_time_min": 3,
             "elevation_gain_ft": 20, "hidden_fields": [], "low_confidence_reasons": ["merged_same_name"]},
            {"trail_id": ids[1], "length_mi": 2.0, "mapped_length_mi": 2.0, "est_time_min": 50,
             "elevation_gain_ft": 200, "hidden_fields": [], "low_confidence_reasons": ["suspect_manager"]}])
        got = trail_facts._mongo_provider(ids)
        lc, ok = got[ids[0]], got[ids[1]]
        assert set(lc["hidden_fields"]) >= {"length", "elevation", "time"}
        for key in ("mapped_miles", "listed_miles", "time_min", "elevation_gain_ft"):
            assert key not in lc
        assert ok["mapped_miles"] == 2.0 and ok["time_min"] == 50 and "hidden_fields" not in ok
    finally:
        for c in ("trails", "trail_metrics"):
            raw[c].delete_many({"trail_id": {"$in": ids}})
        trail_facts.reset_client()
