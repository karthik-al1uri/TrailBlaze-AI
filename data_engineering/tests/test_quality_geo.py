"""Stage 4.5a: lengths, stitching, fragment removal, resampling on synthetic geometries (offline)."""

import pytest

from data_engineering.quality import geo

LAT0 = 39.0
MI_PER_DEG_LAT = 69.09


def line(lng0, lat0, n, dlng=0.001, dlat=0.0):
    return [[lng0 + i * dlng, lat0 + i * dlat] for i in range(n)]


def test_haversine_one_degree_of_latitude():
    assert geo.haversine_mi(39.0, -105.0, 40.0, -105.0) == pytest.approx(69.09, abs=0.1)


def test_path_length_sums_segments_without_gaps():
    a = line(-105.0, LAT0, 11)            # 0.01 deg lng
    b = line(-104.9, LAT0, 11)            # starts 0.09 deg later: the gap is not counted
    one = geo.path_length_mi(a)
    assert geo.paths_length_mi([a, b]) == pytest.approx(2 * one)


def test_clean_input_drops_duplicates_and_tiny_segments():
    out = geo.clean_input([[[1, 2], [1, 2], [3, 4]], [[5, 6]], [], [[7, 8], [9, 10, 99]]])
    assert out == [[[1.0, 2.0], [3.0, 4.0]], [[7.0, 8.0], [9.0, 10.0]]]


def test_stitch_orders_and_reverses_segments():
    a = line(-105.00, LAT0, 11)           # west to east, 0.01 deg
    b = line(-104.99, LAT0, 11)           # continues a
    c_rev = line(-104.98, LAT0, 11)[::-1]  # continues b but stored east to west
    out = geo.stitch([c_rev, a, b])        # file order is scrambled
    # every segment starts where the previous one ends
    for p, q in zip(out, out[1:]):
        assert geo.pt_dist_mi(p[-1], q[0]) < 0.05
    xs = [pt[0] for seg in out for pt in seg]
    steps = [b - a for a, b in zip(xs, xs[1:])]
    assert all(d >= -1e-9 for d in steps) or all(d <= 1e-9 for d in steps)  # one walking direction
    assert sum(len(s) for s in out) == 33


def test_stitch_prepends_when_head_is_closer():
    long_mid = line(-105.0, LAT0, 31)       # the longest: the chain starts here
    west = line(-105.02, LAT0, 21)          # ends at -105.0: attaches to the head
    out = geo.stitch([long_mid, west])
    assert out[0] == west and out[1] == long_mid


def test_clean_route_drops_tiny_far_fragment_but_keeps_close_and_long_ones():
    main = line(-105.0, LAT0, 101)                       # about 5.4 mi... 0.1 deg lng
    dash = [[-105.0, LAT0 + 0.2], [-105.0005, LAT0 + 0.2]]  # tiny, about 13 mi away
    near_dash = [[-104.95, LAT0 + 0.0003], [-104.9505, LAT0 + 0.0003]]  # tiny but on the line
    far_long = line(-105.0, LAT0 + 0.2, 21)              # 13 mi away, longer than 0.1 mi: another cluster
    r = geo.clean_route([dash, main, near_dash, far_long])
    assert r["fragments_dropped"] == 1
    assert r["clusters_dropped"] == 1 and r["ambiguous_cluster"]   # no anchor, no listed: longest kept
    assert len(r["paths"]) == 2
    assert r["changed"] is True
    # start/end sit on the real ends of the main line
    assert r["start"]["lng"] == pytest.approx(-105.0)
    r = geo.clean_route([dash, main, near_dash, far_long], anchor=(LAT0 + 0.2, -104.99))
    assert r["clusters_dropped"] == 1 and r["paths"] == [far_long]
    r = geo.clean_route([dash, main, near_dash])
    assert len(r["paths"]) == 2 and r["clusters_dropped"] == 0
    assert r["paths"][1] == [[-104.95, LAT0 + 0.0003], [-104.9505, LAT0 + 0.0003]]  # side piece after the chain
    assert r["end"]["lng"] == pytest.approx(-105.0 + 100 * 0.001)


def test_clean_route_single_segment_unchanged():
    one = line(-105.0, LAT0, 20)
    r = geo.clean_route([one])
    assert r["changed"] is False and r["paths"] == [one]
    assert r["start"] == {"lat": LAT0, "lng": -105.0}
    assert r["end"]["lng"] == pytest.approx(-105.0 + 19 * 0.001)
    assert r["length_mi"] == pytest.approx(geo.path_length_mi(one))


def test_clean_route_county_road_like_example():
    """Segments stored out of order (as in cotrex:13341242): start and end come from the chain."""
    west = line(-108.73, 39.35, 50)
    mid = line(-108.68, 39.35, 50)
    east = line(-108.63, 39.35, 50)
    r = geo.clean_route([mid, east, west])  # file order is not walking order
    assert r["paths"] == [west, mid, east]
    assert r["start"]["lng"] == pytest.approx(-108.73)
    assert r["end"]["lng"] == pytest.approx(-108.63 + 49 * 0.001)
    assert r["changed"] is True and r["fragments_dropped"] == 0
    assert r["length_mi"] == pytest.approx(geo.paths_length_mi([west, mid, east]))


def test_clean_route_empty():
    r = geo.clean_route([])
    assert r["paths"] == [] and r["start"] is None and r["length_mi"] == 0.0


def test_resample_bounds_and_distances():
    p = line(-105.0, LAT0, 501)  # 0.5 deg lng, about 27 mi
    pts = geo.resample([p], step_m=150, min_points=30, max_points=200)
    assert len(pts) == 200  # capped
    assert pts[0]["distance_mi"] == 0
    assert pts[-1]["distance_mi"] == pytest.approx(geo.path_length_mi(p))
    assert all(b["distance_mi"] >= a["distance_mi"] for a, b in zip(pts, pts[1:]))
    assert pts[-1]["lng"] == pytest.approx(p[-1][0])


def test_resample_short_route_gets_minimum_points_and_spans_all_segments():
    a, b = line(-105.0, LAT0, 5), line(-104.99, LAT0, 5)
    pts = geo.resample([a, b], step_m=150, min_points=30, max_points=200)
    assert len(pts) == 30
    assert pts[-1]["lng"] == pytest.approx(b[-1][0])
    assert any(abs(p["lng"] - a[-1][0]) < 1e-3 for p in pts)


def test_point_to_path():
    p = line(-105.0, LAT0, 11)
    d = geo.point_to_path_mi([-104.995, LAT0 + 0.001], p)
    assert d == pytest.approx(0.001 * MI_PER_DEG_LAT, rel=0.05)


# ---- same-name merges: several far-apart clusters of one route ----

def two_clusters():
    """Cluster A: 2 connected segments near (-104.775, 38.88), about 0.7 mi. Cluster B: 3 segments
    about 6 mi west, about 2.1 mi."""
    a = [line(-104.775, 38.88, 6, dlng=0.002), line(-104.765, 38.88, 6, dlng=0.002)]
    b = [line(-104.88, 38.85, 8, dlng=0.002), line(-104.866, 38.85, 8, dlng=0.002),
         line(-104.852, 38.85, 8, dlng=0.002)]
    return a, b


def test_far_clusters_keep_the_one_at_the_trail_location():
    a, b = two_clusters()
    for anchor, want in (((38.8805, -104.77), a), ((38.8505, -104.87), b)):
        r = geo.clean_route(b + a, anchor=anchor, listed_mi=0.7)
        assert r["clusters_dropped"] == 1 and r["changed"] and not r["ambiguous_cluster"]
        assert r["length_mi"] == pytest.approx(geo.paths_length_mi(want))
        assert r["dropped_length_mi"] == pytest.approx(
            geo.paths_length_mi(a + b) - geo.paths_length_mi(want))
        xs = [p[0] for seg in r["paths"] for p in seg]
        assert (max(xs) < -104.7 and min(xs) > -104.9)
        assert len(r["paths"]) == len(want)
        assert r["start"]["lng"] in (want[0][0][0], want[0][-1][0], want[1][0][0], want[1][-1][0],
                                     want[-1][0][0], want[-1][-1][0])


def test_far_clusters_tie_uses_listed_length():
    a, b = two_clusters()
    la, lb = geo.paths_length_mi(a), geo.paths_length_mi(b)
    r = geo.clean_route(a + b, anchor=None, listed_mi=lb)
    assert r["length_mi"] == pytest.approx(lb) and not r["ambiguous_cluster"]
    r = geo.clean_route(a + b, anchor=(38.87, -104.82), listed_mi=la)   # anchor in between: undecided
    assert r["length_mi"] == pytest.approx(la) and not r["ambiguous_cluster"]


def test_far_clusters_ambiguous_when_listed_matches_neither():
    a, b = two_clusters()
    r = geo.clean_route(a + b, anchor=None, listed_mi=30.0)
    assert r["clusters_dropped"] == 1 and r["ambiguous_cluster"]
    r = geo.clean_route(a + b, anchor=None, listed_mi=None)   # no listed length: longest, flagged
    assert r["length_mi"] == pytest.approx(geo.paths_length_mi(b)) and r["ambiguous_cluster"]


def test_single_cluster_is_unchanged():
    a, _ = two_clusters()
    r = geo.clean_route(a, anchor=(38.88, -104.77), listed_mi=0.7)
    assert r["clusters_dropped"] == 0 and r["dropped_length_mi"] == 0 and not r["ambiguous_cluster"]
    assert r["length_mi"] == pytest.approx(geo.paths_length_mi(a))
    # a gap under the far-cluster distance (0.5 mi) does not split the route
    gap = [line(-104.775, 38.88, 6, dlng=0.002), line(-104.760, 38.88, 6, dlng=0.002)]
    assert geo.clean_route(gap)["clusters_dropped"] == 0


def test_run_geometry_recomputes_metrics_and_clears_stale_profile():
    import uuid
    from data_engineering.quality import routes_step
    from data_engineering.quality.store import get_db
    pymongo = pytest.importorskip("pymongo")
    try:
        db = get_db(name=f"test_routes_{uuid.uuid4().hex[:8]}")
        db.client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    try:
        a, b = two_clusters()
        a_ = a
        tid = "cotrex:1"
        db.trails.insert_one({"trail_id": tid, "name": "Mesa Trail", "source": "COTREX", "length_miles": round(geo.paths_length_mi(a_), 2)})
        db.trail_locations.insert_one({"trail_id": tid, "lat": 38.8805, "lng": -104.77})
        db.trail_geometry.insert_one({"trail_id": tid, "source": "COTREX", "name": "Mesa Trail", "paths": b + a})
        # state before the fix: both clusters summed, stale profile and computed gain
        whole = round(geo.paths_length_mi(a + b), 3)
        db.trail_routes.insert_one({"trail_id": tid, "length_mi": whole, "paths": a + b})
        db.trail_profiles.insert_one({"trail_id": tid, "points": [{"distance_mi": 0}]})
        db.trail_metrics.insert_one({"trail_id": tid, "listed_length_mi": round(geo.paths_length_mi(a), 2), "mapped_length_mi": whole,
                                     "elevation_gain_ft_computed": 900.0, "profile_points": 30})
        st = routes_step.run_geometry(db, force=True)
        m = db.trail_metrics.find_one({"trail_id": tid})
        want = round(geo.paths_length_mi(a), 3)
        assert st["with_clusters_dropped"] == 1 and st["stale_profiles_cleared"] == 1
        assert m["mapped_length_mi"] == want and m["clusters_dropped"] == 1
        assert m["length_primary"] == "listed" and m["length_mi"] == round(geo.paths_length_mi(a), 2)
        assert m["elevation_gain_ft_computed"] is None and m["est_time_min"] is not None
        assert m["start"]["lng"] >= -104.78 and m["end"]["lng"] >= -104.78
        assert "merged_same_name" not in m["low_confidence_reasons"]
        assert db.trail_profiles.count_documents({}) == 0
        assert db.trail_routes.find_one({"trail_id": tid})["dropped_length_mi"] > 0
    finally:
        db.client.drop_database(db.name)


def test_long_trail_with_a_data_gap_is_kept_whole_when_the_listed_length_fits():
    a, b = two_clusters()
    whole = geo.paths_length_mi(a + b)
    r = geo.clean_route(a + b, anchor=(38.8805, -104.77), listed_mi=round(whole, 1))
    assert r["clusters_dropped"] == 0 and r["length_mi"] == pytest.approx(whole)
