"""USFS and NPS per-trail records from mocked features (no network)."""

from data_engineering.connectors import nps_rmnp_connector as nps
from data_engineering.connectors import usfs_connector as usfs


def usfs_feat(name, no, path, **extra):
    attrs = {"trail_name": name, "trail_no": no, "trail_class": "3", "gis_miles": 1.0,
             "admin_org": "021209"}
    attrs.update(extra)
    return {"attributes": attrs, "geometry": {"paths": [path]}}


def test_usfs_record_keeps_trail_no_and_paths():
    feats = [
        usfs_feat("Alpha", "667", [[-105.5, 40.0], [-105.5, 40.01]]),
        usfs_feat("Alpha", "667", [[-105.5, 40.01], [-105.5, 40.02]]),
        usfs_feat("Beta", "100", [[-105.4, 40.0], [-105.4, 40.01]]),
        usfs_feat("Gamma", "100", [[-105.3, 40.0], [-105.3, 40.01]]),
        usfs_feat("", "1", [[-105.3, 40.0], [-105.3, 40.01]]),
    ]
    merged, skipped, errors = usfs.merge_features(feats)
    assert skipped == 1 and errors == 0
    recs = {r["name"]: r for r in usfs.trail_records(merged)}
    a = recs["Alpha"]
    assert a["trail_id"] == "usfs:667"
    assert a["source_ids"] == {"trail_nos": ["667"]}
    assert len(a["paths"]) == 2 and a["length_mi"] == 2.0
    assert a["centroid"] == (40.01, -105.5)
    assert recs["Beta"]["trail_id"] == "usfs:100-beta"
    assert recs["Gamma"]["trail_id"] == "usfs:100-gamma"
    # loader behaviour unchanged: merged doc still has averaged lat/lng
    assert merged["Alpha"]["doc"]["lat"] == round((40.005 + 40.015) / 2, 6)


def nps_feat(name, fid, oid, path):
    return {"attributes": {"TRLNAME": name, "FEATUREID": fid, "OBJECTID_12": oid,
                           "TRLSTATUS": "Existing", "Lngth_Mile": 0.5, "TRLCLASS": "Class 3: Developed"},
            "geometry": {"paths": [path]}}


def test_nps_records():
    feats = [
        nps_feat("Bear Lake", "F1", 1, [[-105.6, 40.3], [-105.6, 40.31]]),
        nps_feat("Bear Lake", "F1", 2, [[-105.6, 40.31], [-105.6, 40.32]]),
        nps_feat("Loch", "", 3, [[-105.7, 40.3], [-105.7, 40.31]]),
    ]
    merged, _, _ = nps.merge_features(feats)
    recs = {r["name"]: r for r in nps.trail_records(merged)}
    assert recs["Bear Lake"]["trail_id"] == "nps:F1"
    assert recs["Bear Lake"]["source_ids"]["object_ids"] == [1, 2]
    assert len(recs["Bear Lake"]["paths"]) == 2
    assert recs["Loch"]["trail_id"] == "nps:n-loch"
    assert recs["Loch"]["centroid"] is not None
