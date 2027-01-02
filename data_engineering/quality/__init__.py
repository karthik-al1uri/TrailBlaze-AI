"""Stage 4.5a data-quality batches (lengths, elevation, geometry, bad data, photos).

Entry point: python -m data_engineering.quality.run --steps lengths,elevation,geometry,bad_data,photos
Results go to new collections only (trail_metrics, trail_profiles, trail_routes, trail_photos_v2);
trails, trail_geometry and trail_locations are never modified.
"""
