"""Ask AI answer quality: the context block, follow-ups, answer rules, the post-check, <thought>."""

from datetime import date, timedelta
from unittest.mock import patch

import pytest
from langchain_core.documents import Document

from ai.eval.fakes import FakeAgentModel, KeywordIndex
from ai.langgraph import agents, context as ctx, pipeline
from ai.langgraph.postcheck import check_answer, grounded
from ai.langgraph.router_rules import offtopic, rule_route
from ai.llm_config import ThoughtStripper, strip_thought
from ai.services import trail_facts


def doc(tid, name, **meta):
    base = {"trail_id": tid, "name": name, "location": "Boulder", "difficulty": "moderate",
            "distance_miles": 3.9, "elevation_gain_ft": 700, "source": "cotrex",
            "manager": "City of Boulder", "region": "Boulder", "nearby_city": "Boulder",
            "dogs": "leashed", "lat": 40.0, "lng": -105.27}
    base.update(meta)
    return Document(page_content=f"{name} is a Colorado trail. Surface: dirt.", metadata=base)


MESA = doc("cotrex:1", "Mesa Trail")
BEAR = doc("osm:2", "Bear Peak Trail", difficulty="hard", distance_miles=5.0, elevation_gain_ft=2400,
           manager="OpenStreetMap Contributors", dogs="unknown")
ROYAL = doc("osm:3", "Royal Arch Trail", difficulty="easy", distance_miles=0.18, elevation_gain_ft=None)
INDEX = KeywordIndex([MESA, BEAR, ROYAL])

EXTRA = {
    "cotrex:1": {"mapped_miles": 4.05, "listed_miles": 3.9, "time_min": 95, "surface": "dirt",
                 "conditions": [{"condition": "Muddy", "note": "after rain", "days_ago": 2},
                                {"condition": "Clear", "note": "", "days_ago": 30}],
                 "reviews": {"count": 12, "avg": 4.3}, "alerts": [{"title": "Bridge closed", "category": "Closure"}]},
    "osm:2": {"reviews": {"count": 0, "avg": None}},
}


@pytest.fixture(autouse=True)
def facts(monkeypatch):
    trail_facts.set_provider(lambda ids: {i: EXTRA[i] for i in ids if i in EXTRA})
    yield
    trail_facts.set_provider(None)


def fact(d, key=None):
    return ctx.trail_fact(d, EXTRA.get(key or d.metadata["trail_id"]))


# ---- (1) the context block -------------------------------------------------------------

def block(**kw):
    facts_ = kw.pop("facts", [fact(MESA), fact(BEAR)])
    base = dict(query="easy hikes near Boulder", history=[], followup={"kind": None, "shown": []},
                app={}, facts=facts_, names={}, weather_context="", day=ctx.day_asked("x"),
                missing=[], route="trail")
    base.update(kw)
    return ctx.build_context_block(**base)


def test_trail_facts_section_has_ids_mapped_length_time_and_counted_reviews():
    text = block()
    assert "Trail 1: Mesa Trail" in text and "trail_id: cotrex:1" in text
    assert "Length: 4.05 mi (mapped route); listed 3.9 mi" in text      # mapped wins, listed shown
    assert "Time: about 1 h 35 min" in text
    assert "Elevation gain: 700 ft" in text and "Difficulty: moderate" in text
    assert "Dogs: leashed" in text and "Surface: dirt" in text and "Land manager: City of Boulder" in text
    assert "Condition report (2 d ago): Muddy - after rain" in text
    assert "STALE" in text                                               # the 30 day old report
    assert "Reviews: 12 counted, average 4.3/5" in text
    assert "NPS alert: Bridge closed (Closure)" in text


def test_fields_that_do_not_exist_are_skipped_and_fake_managers_are_not_shown():
    text = block(facts=[fact(BEAR), fact(ROYAL)])
    bear = text.split("Trail 2:")[0]
    assert "Length: 5 mi (listed)" in bear                               # no mapped length: listed
    assert "Land manager" not in bear                                    # OpenStreetMap Contributors is a credit
    assert "Dogs" not in bear                                            # unknown
    assert "Reviews: none counted yet" in bear
    royal = text.split("Trail 2:")[1]
    assert "Elevation gain" not in royal and "Time:" not in royal and "Condition report" not in royal


def test_hidden_fragment_numbers_are_not_stated():
    f = ctx.trail_fact(ROYAL, {"mapped_miles": 0.177, "elevation_gain_ft": 95, "hidden_fields": ["length", "elevation", "time"]})
    text = ctx.format_fact(f, 1)
    assert "Length: not reliable for this trail" in text and "Time: not reliable for this trail" in text
    assert "Elevation gain: not reliable for this trail" in text
    assert "0.177" not in text and "95" not in text


def test_a_mapped_route_far_from_the_listed_length_wins_alone():
    f = ctx.trail_fact(MESA, {"mapped_miles": 9.0, "listed_miles": 0.7})
    assert f["miles"] == 9.0 and f["listed_miles"] is None


def test_conversation_and_shown_trails_keep_ids_and_order():
    history = [{"role": "user", "content": "Easy hikes near Boulder"},
               {"role": "assistant", "content": "Try **Mesa Trail** and **Bear Peak Trail**.",
                "trails": [{"trail_id": "cotrex:1", "name": "Mesa Trail"}, {"trail_id": "osm:2", "name": "Bear Peak Trail"}]}]
    fu = ctx.resolve_followup("how long is the second one?", history)
    text = block(history=history, followup=fu)
    assert "User: Easy hikes near Boulder" in text
    assert "1. Mesa Trail [cotrex:1]\n    2. Bear Peak Trail [osm:2]" in text
    assert "It refers to: Bear Peak Trail." in text


def test_app_context_section_and_location_only_when_shared():
    app = ctx.clean_app_context({
        "view": {"south": 39.9, "west": -105.4, "north": 40.1, "east": -105.1}, "place": "Boulder",
        "filters": {"difficulty": ["easy"], "dogs": True, "max_miles": 5},
        "open_trail": "cotrex:1", "saved_trail_ids": ["osm:2", "bad id"],
        "user_location": {"lat": 40.0149, "lng": -105.2705}})
    text = block(app=app, names={"cotrex:1": "Mesa Trail", "osm:2": "Bear Peak Trail"})
    assert "Searched place: Boulder" in text and "Map area: lat 39.90 to 40.10" in text
    assert "Active filters: difficulty easy, dogs allowed, under 5 mi" in text
    assert "Trail the user has open: Mesa Trail [cotrex:1]" in text
    assert "Saved trails: Bear Peak Trail [osm:2]" in text
    assert "User location (shared by the user): about 40.01, -105.27" in text
    no_loc = block(app=ctx.clean_app_context({"place": "Boulder"}))
    assert "User location" not in no_loc


def test_client_context_is_whitelisted_and_clamped():
    app = ctx.clean_app_context({"place": "Bo<script>ulder" + "x" * 200, "open_trail": "drop table", "evil": 1,
                                 "view": {"south": 50, "west": 0, "north": 40, "east": 1},  # south > north
                                 "user_location": {"lat": 999, "lng": 0}, "saved_trail_ids": "nope"})
    assert set(app) == {"place"} and "<" not in app["place"] and len(app["place"]) <= 80
    assert ctx.clean_app_context("junk") == {}


def test_weather_section_is_for_the_day_asked():
    today = date(2027, 1, 1)
    day = ctx.day_asked("what about tomorrow?", today)
    w = "Sunny now.\n\n4-Day Forecast for X:\n  2027-01-01: Clear, High 40\u00b0F\n  2027-01-02: Snow, High 20\u00b0F / Low 5\u00b0F"
    text = ctx.weather_section(w, day)
    assert "Day asked about: tomorrow" in text and "Forecast for that day:  2027-01-02: Snow" in text
    far = ctx.day_asked("saturday", date(2027, 1, 4))
    assert far["date"] == date(2027, 1, 9)
    assert "No forecast is available" in ctx.weather_section(w, far)
    assert "not stated, so the weather below is for today" in ctx.weather_section(w, ctx.day_asked("hiking"))


def test_missing_details_flagged_only_when_they_matter():
    day = ctx.day_asked("x")
    assert ctx.missing_details("Recommend a hike", "trail", False, False, False, day) == ["place", "difficulty"]
    assert ctx.missing_details("Easy hike near Boulder", "trail", True, False, True, day) == []
    assert ctx.missing_details("how long is it", "trail", False, True, False, day) == []
    assert ctx.missing_details("recipe", "offtopic", False, False, False, day) == []
    assert "MISSING DETAILS" in block(missing=["place"])


# ---- (2) follow-ups --------------------------------------------------------------------

SHOWN = [{"role": "user", "content": "Moderate hikes near Boulder"},
         {"role": "assistant", "content": "A, B, C", "trails": [
             {"trail_id": "cotrex:1", "name": "Mesa Trail"}, {"trail_id": "osm:2", "name": "Bear Peak Trail"},
             {"trail_id": "osm:3", "name": "Royal Arch Trail"}]}]


@pytest.mark.parametrize("q,ids", [
    ("How long is the second one?", ["osm:2"]), ("tell me about the first one", ["cotrex:1"]),
    ("what about the last one", ["osm:3"]), ("is trail #3 muddy?", ["osm:3"]),
    ("Which of those is the shortest?", ["cotrex:1", "osm:2", "osm:3"]),
])
def test_followups_resolve_against_the_trails_shown(q, ids):
    fu = ctx.resolve_followup(q, SHOWN)
    assert fu["target_ids"] == ids and not fu["unresolved"]


def test_a_follow_up_past_the_end_is_unresolved_not_guessed():
    fu = ctx.resolve_followup("how long is the fifth one?", SHOWN)
    assert fu["target_ids"] == [] and "only 3 trails were shown" in fu["unresolved"]
    assert "no trails were shown" in ctx.resolve_followup("the second one?", [{"role": "user", "content": "hi"}])["unresolved"]


def test_pronouns_use_the_open_trail_or_the_single_trail_shown():
    assert ctx.resolve_followup("can I bring my dog there?", SHOWN, {"open_trail": "osm:3"})["target_ids"] == ["osm:3"]
    one = [SHOWN[0], {**SHOWN[1], "trails": SHOWN[1]["trails"][:1]}]
    assert ctx.resolve_followup("how long is it?", one)["target_ids"] == ["cotrex:1"]
    assert ctx.resolve_followup("how long is it?", SHOWN)["unresolved"]   # three shown: which?


def test_a_refinement_is_searched_with_the_earlier_question():
    fu = ctx.resolve_followup("What about dog-friendly ones?", SHOWN)
    assert fu["kind"] == "refine" and fu["query"].startswith("Moderate hikes near Boulder;")
    assert fu["query"].endswith("What about dog-friendly ones?")
    assert ctx.resolve_followup("Easy hikes near Vail", [])["kind"] is None   # nothing to refer to


def test_vector_agent_fetches_the_trail_a_follow_up_means_without_a_search():
    class NoSearch(KeywordIndex):
        def similarity_search(self, *a, **k):
            raise AssertionError("no search needed for 'the second one'")

    state = {"user_query": "How long is the second one?", "chat_history": SHOWN, "app_context": {},
             "route": "trail", "source_filter": None, "region_filter": None}
    out = agents.vector_agent(state, NoSearch([MESA, BEAR, ROYAL]))
    assert [d.metadata["trail_id"] for d in out["retrieved_docs"]] == ["osm:2"]
    assert out["trail_facts"][0]["name"] == "Bear Peak Trail"


def test_retrieval_inherits_the_place_of_an_earlier_turn_for_a_refinement():
    place, coords = agents.resolve_place_ctx("What about dog-friendly ones?",
                                             [{"role": "user", "content": "Easy hikes near Boulder"}], {})
    assert place == "boulder" and coords
    assert agents.resolve_place_ctx("Easy hikes", [{"role": "user", "content": "near Boulder"}], {}) == (None, None)


def test_app_place_and_map_area_bias_retrieval_but_a_named_place_wins():
    app = ctx.clean_app_context({"place": "Salida"})
    assert agents.resolve_place_ctx("easy hikes", [], app)[0] == "salida"
    assert agents.resolve_place_ctx("easy hikes near Vail", [], app)[0] == "vail"
    view = ctx.clean_app_context({"view": {"south": 39.9, "west": -105.4, "north": 40.1, "east": -105.1}})
    name, coords = agents.resolve_place_ctx("easy hikes", [], view)
    assert name == "the map area" and coords == pytest.approx((40.0, -105.25))
    state_wide = ctx.clean_app_context({"view": {"south": 37, "west": -109, "north": 41, "east": -102}})
    assert agents.resolve_place_ctx("easy hikes", [], state_wide) == (None, None)
    loc = ctx.clean_app_context({"user_location": {"lat": 40.01, "lng": -105.27}})
    assert agents.resolve_place_ctx("hikes near me", [], loc)[0] == "your location"
    assert agents.resolve_place_ctx("hikes near me", [], {}) == (None, None)   # not shared: never guessed


def test_router_sends_follow_ups_to_the_right_path():
    assert rule_route("How long is the second one?", SHOWN)["route"] == "trail"
    assert rule_route("What's the weather at the second one?", SHOWN)["route"] == "both"
    assert rule_route("What is the weather like there?", [{"role": "user", "content": "x"}])["route"] == "weather"
    assert rule_route("make it easier", SHOWN)["route"] == "trail"
    assert rule_route("and then?") is None                                  # ambiguous: the model decides
    up = agents.upgrade_weather_route
    assert up("weather", None, "Any ice or snow on Quandary Peak right now?") == "both"   # a trail by name
    assert up("weather", None, "What's the weather forecast for hiking?") == "weather"    # general
    assert up("weather", (1, 2), "Any snow on Quandary Peak?") == "weather"               # a place is known


@pytest.mark.parametrize("q", ["Best hikes in Yosemite National Park", "recipe for green chile stew",
                               "What is bitcoin worth", "write python to scrape trail data",
                               "Is Angels Landing in Zion open?"])
def test_offtopic_and_outside_colorado_skip_retrieval(q):
    assert offtopic(q) and rule_route(q)["route"] == "offtopic"


@pytest.mark.parametrize("q", ["Easy hikes near Boulder", "Rocky Mountain National Park hikes",
                               "best pizza trail loop near Denver"])
def test_real_questions_are_not_offtopic(q):
    assert not offtopic(q)


# ---- (3) answer rules with a fake model -------------------------------------------------

def run(query, history=None, app=None, model=None, index=INDEX):
    with patch.object(agents, "_get_llm", lambda: model or FakeAgentModel()):
        return list(pipeline.stream_pipeline(index, query, history or [], "en", app_context=app))


@pytest.fixture(autouse=True)
def fake_model(monkeypatch):
    monkeypatch.setattr(agents, "_get_llm", lambda: FakeAgentModel())
    import requests
    from ai.eval.fakes import fake_requests_get
    from ai.services import geocode, weather
    monkeypatch.setattr(requests, "get", fake_requests_get)
    weather._weather_cache.clear()
    geocode._cache.clear()
    yield
    weather._weather_cache.clear()
    geocode._cache.clear()


def final(events):
    return events[-1]["result"]


def test_clarifying_question_when_place_and_difficulty_are_missing():
    res = final(run("Recommend a hike"))
    assert "MISSING DETAILS" in "".join(m.content for m in agents.synth_messages(res))
    assert res["answer"].endswith("?") and res["trail_ids"] == []            # one question, no cards


def test_no_clarifying_prompt_when_the_question_names_place_and_difficulty():
    res = final(run("Easy hikes near Boulder"))
    assert "MISSING DETAILS" not in agents.synth_messages(res)[-1].content
    assert res["trail_ids"]


def test_off_topic_gets_a_brief_polite_answer_and_no_retrieval_or_cards():
    events = run("Give me a recipe for green chile stew")
    res = final(events)
    assert res["route"] == "offtopic" and res["retrieved_docs"] == [] and res["trail_ids"] == []
    assert len(res["answer"]) < 200 and "Colorado trails" in res["answer"]
    assert "status" in [e["type"] for e in events] and not any(
        e.get("step") in ("searching", "weather") for e in events if e["type"] == "status")


def test_follow_up_answer_names_the_resolved_trail_and_returns_its_id():
    res = final(run("How long is the second one?", SHOWN))
    assert res["trail_ids"] == ["osm:2"] and "Bear Peak Trail" in res["answer"] and "5 miles" in res["answer"]


def test_weather_question_gets_the_forecast_for_the_day_asked():
    res = final(run("what is the weather in Boulder tomorrow?"))
    block_text = agents.synth_messages(res)[-1].content
    assert "Day asked about: tomorrow" in block_text
    assert f"{date.today() + timedelta(days=1):%Y-%m-%d}: " in block_text.split("Forecast for that day:")[1][:40]


# ---- (4) post-check --------------------------------------------------------------------

FACTS = [fact(MESA), fact(BEAR), fact(ROYAL)]


def test_an_invented_trail_id_is_removed_and_a_real_one_is_kept_off_screen():
    text, rep = check_answer("Try **Mesa Trail** (cotrex:1) or osm:999999.", FACTS)
    assert "osm:999999" not in text and "cotrex:1" not in text
    assert rep["invented_ids"] == ["osm:999999"] and rep["mentioned_ids"] == ["cotrex:1"] and rep["changed"]
    assert not grounded(rep)


def test_an_invented_trail_name_is_dropped_with_its_line():
    raw = "Here are options:\n- **Mesa Trail**: 4 mi\n- **Phantom Ridge Trail**: a lovely 9 mile loop\n\nBring water."
    text, rep = check_answer(raw, FACTS)
    assert "Phantom" not in text and "**Mesa Trail**" in text and "Bring water." in text
    assert rep["invented_names"] == ["Phantom Ridge Trail"] and rep["mentioned_ids"] == ["cotrex:1"]


def test_an_invented_name_inside_a_paragraph_drops_only_its_sentence():
    text, _ = check_answer("**Mesa Trail** is lovely. Also see **Ghost Creek Loop** for views. Bring water.", FACTS)
    assert text == "**Mesa Trail** is lovely. Bring water."


def test_a_wrong_length_is_fixed_to_the_facts():
    text, rep = check_answer("**Bear Peak Trail** is a 9.5 mile hike with 2,400 ft of gain.", FACTS)
    assert "5 mile hike" in text and "9.5" not in text and rep["number_fixes"] == 1
    assert rep["fix_details"][0].startswith("miles 9.5 -> 5")


def test_lengths_within_rounding_are_left_alone():
    text, rep = check_answer("**Mesa Trail** is about 4 miles, or 4.05 mi, or 4.1 miles.", FACTS)
    assert rep["number_fixes"] == 0 and not rep["changed"]
    # 3.9 is the listed length, close to the mapped one, so it still counts
    assert check_answer("**Mesa Trail** is 3.9 mi.", FACTS)[1]["number_fixes"] == 0


def test_a_wrong_elevation_gain_is_fixed_but_a_summit_elevation_is_not_touched():
    text, rep = check_answer("**Bear Peak Trail** climbs 1,200 ft of elevation gain.", FACTS)
    assert "2,400 ft of elevation gain" in text and rep["number_fixes"] == 1
    assert check_answer("**Bear Peak Trail** tops out at 8,461 ft.", FACTS)[1]["number_fixes"] == 0


def test_a_wrong_difficulty_is_fixed_and_other_uses_of_the_word_are_not():
    text, rep = check_answer("**Bear Peak Trail** is an easy hike. Bring a hard-shell jacket.", FACTS)
    assert "is a hard hike" in text
    assert "hard-shell" in text and rep["number_fixes"] == 1
    assert check_answer("**Royal Arch Trail** is easy.", FACTS)[1]["number_fixes"] == 0


def test_numbers_in_sentences_about_two_trails_are_checked_against_either():
    ok = check_answer("**Mesa Trail** is 4 mi and **Bear Peak Trail** is 5 mi.", FACTS)[1]
    assert ok["number_fixes"] == 0
    text, rep = check_answer("Compare **Mesa Trail** and **Bear Peak Trail**: one is 12 mi.\nBring water.", FACTS)
    assert "12 mi" not in text and "Bring water." in text and rep["number_fixes"] == 1


def test_a_distance_from_a_place_is_not_a_trail_length():
    assert check_answer("**Mesa Trail** is within 25 miles of Boulder, 40 miles from Denver.", FACTS)[1]["number_fixes"] == 0


def test_a_sentence_after_the_name_inherits_the_trail():
    text, rep = check_answer("I suggest **Bear Peak Trail**. It is 12 miles long.", FACTS)
    assert "It is 5 miles long." in text and rep["number_fixes"] == 1


def test_a_clean_answer_is_returned_untouched_and_heading_bold_is_not_a_trail():
    raw = "### Weather Conditions\n**Safety note**: storms are likely. Try **Mesa Trail**."
    text, rep = check_answer(raw, FACTS)
    assert text == raw and grounded(rep)


def test_an_answer_with_nothing_left_gets_a_plain_fallback():
    text, rep = check_answer("**Phantom Ridge Trail** is great.", FACTS)
    assert rep["emptied"] and "could not confirm" in text


def test_shown_and_open_trails_are_real_even_without_facts():
    text, rep = check_answer("**Mesa Trail** again.", [], [{"trail_id": "cotrex:1", "name": "Mesa Trail"}])
    assert rep["invented_names"] == [] and rep["mentioned_ids"] == []      # real, but no card without facts


def test_stream_sends_replace_and_the_final_answer_is_the_checked_one():
    events = run("Easy hikes near Boulder", model=FakeAgentModel(invent=True))
    kinds = [e["type"] for e in events]
    assert kinds.count("replace") == 1 and kinds.index("replace") > max(i for i, k in enumerate(kinds) if k == "delta")
    streamed = "".join(e["text"] for e in events if e["type"] == "delta").strip()
    replaced = next(e["text"] for e in events if e["type"] == "replace")
    res = final(events)
    assert "Phantom Ridge" in streamed and "Phantom" not in replaced
    assert res["answer"] == replaced and res["postcheck"]["invented_names"] == ["Phantom Ridge Trail"]
    assert kinds[-1] == "final"


def test_no_replace_event_when_the_text_is_clean():
    events = run("Easy hikes near Boulder")
    assert "replace" not in [e["type"] for e in events]


def test_graph_path_checks_the_answer_too():
    state = {"user_query": "easy hikes near Boulder", "place_coords": (40.0, -105.27), "trail_facts": FACTS, "known_trails": [], "chat_history": [], "app_context": {},
             "route": "trail", "language": "en", "retrieved_docs": [MESA]}
    with patch.object(agents, "_get_llm", lambda: FakeAgentModel(invent=True)):
        out = agents.synthesizer_agent(state)
    assert "Phantom" not in out["answer"] and out["trail_ids"] == ["cotrex:1"]


# ---- <thought> stripper ----------------------------------------------------------------

def test_thought_block_is_stripped_in_one_piece():
    assert strip_thought("<thought>I should list trails.</thought>\n\nTry **Mesa Trail**.") == "Try **Mesa Trail**."
    assert strip_thought("No thought here.") == "No thought here."
    assert strip_thought("<thought>never closed") == ""
    assert strip_thought("Try it <thought>later</thought>") == "Try it <thought>later</thought>"  # only a leading block


@pytest.mark.parametrize("size", [1, 2, 3, 5, 100])
def test_thought_block_is_stripped_across_any_chunking(size):
    raw = "<thought>plan: a, b, c</thought>  Answer with **bold** text."
    s = ThoughtStripper()
    out = "".join(s.feed(raw[i:i + size]) for i in range(0, len(raw), size)) + s.flush()
    assert out == "Answer with **bold** text."


def test_a_normal_answer_streams_through_and_a_short_one_is_flushed():
    s = ThoughtStripper()
    assert s.feed("Hello there") == "Hello there" and s.feed(" friend") == " friend"
    s2 = ThoughtStripper()
    assert s2.feed("<") == "" and s2.flush() == "<"


def test_pipeline_never_streams_or_saves_a_thought_block():
    class Thinking(FakeAgentModel):
        def stream(self, messages):
            from langchain_core.messages import AIMessageChunk
            yield AIMessageChunk(content="<thou")
            yield AIMessageChunk(content="ght>secret plan</thought>")
            for chunk in super().stream(messages):
                yield chunk

    events = run("Easy hikes near Boulder", model=Thinking())
    streamed = "".join(e["text"] for e in events if e["type"] == "delta")
    assert "thought" not in streamed and "secret" not in streamed
    assert "secret" not in final(events)["answer"]


def test_token_usage_is_not_summed_when_a_provider_repeats_the_running_total():
    class Cumulative(FakeAgentModel):
        def stream(self, messages):
            from langchain_core.messages import AIMessageChunk
            for i, word in enumerate(["Try ", "**Mesa ", "Trail**."], 1):
                yield AIMessageChunk(content=word, usage_metadata={
                    "input_tokens": 100, "output_tokens": 2 * i, "total_tokens": 100 + 40 * i})

    res = final(run("Easy hikes near Boulder", model=Cumulative()))
    # last chunk: 100 in; output 6, but the total says 120 more were produced (hidden reasoning)
    assert [{k: v for k, v in c.items() if k != "model"} for c in res["llm_usage"]] == [
        {"input_tokens": 100, "output_tokens": 120, "estimated": False}]  # each call also names its model
