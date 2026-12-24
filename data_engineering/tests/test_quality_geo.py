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
    far_long = line(-105.0, LAT0 + 0.2, 21)              # far away but longer than 0.1 mi: kept
    r = geo.clean_route([dash, main, near_dash, far_long])
    assert r["fragments_dropped"] == 1
    assert len(r["paths"]) == 3
    assert r["changed"] is True
    # start/end sit on the real ends of the main line, not on the detached piece
    assert r["start"]["lng"] == pytest.approx(-105.0)
    assert r["paths"][-1] in (far_long, far_long[::-1])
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
