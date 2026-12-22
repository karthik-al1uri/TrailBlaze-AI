"""
Load the non-COTREX trail sources into MongoDB.

    python -m data_engineering.load_all --sources usfs,osm,nps [--allow-remote]

Sources always run in the order NPS -> USFS -> OSM, whatever order they are
given in: the OSM loader deduplicates against the trails already in the
database, so it has to run last. COTREX is loaded separately by
data_engineering/connectors/mongo_loader.py.

Each loader calls a live public API (no keys) and upserts into `trails` and
`trail_centroids`. MONGO_URI comes from the root .env; only a local MongoDB is
accepted unless --allow-remote is passed.
"""

import argparse
import asyncio
import importlib
import os
import sys

from dotenv import load_dotenv

from data_engineering.connectors.mongo_guard import check_mongo_uri

ROOT_ENV = os.path.join(os.path.dirname(__file__), "..", ".env")

# Run order matters (see the module docstring).
LOADERS = {
    "nps": "data_engineering.connectors.nps_rmnp_connector",
    "usfs": "data_engineering.connectors.usfs_connector",
    "osm": "data_engineering.connectors.osm_overpass_connector",
}


def parse_sources(value: str) -> list:
    """Return the requested sources in run order; reject unknown names."""
    requested = {s.strip().lower() for s in value.split(",") if s.strip()}
    unknown = requested - LOADERS.keys()
    if unknown:
        raise SystemExit(f"Unknown source(s): {', '.join(sorted(unknown))}. "
                         f"Choose from: {', '.join(LOADERS)}")
    return [s for s in LOADERS if s in requested]


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description="Load USFS, OSM and NPS trails into MongoDB.")
    parser.add_argument("--sources", default="nps,usfs,osm",
                        help="comma-separated subset of nps,usfs,osm (default: all)")
    parser.add_argument("--allow-remote", action="store_true",
                        help="allow writing to a non-local MongoDB host")
    args = parser.parse_args(argv)

    sources = parse_sources(args.sources)
    load_dotenv(ROOT_ENV)
    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        sys.exit("MONGO_URI not set. Add it to the root .env")
    check_mongo_uri(mongo_uri, args.allow_remote)  # fail before any API call

    for source in sources:
        print(f"\n=== Loading {source.upper()} ===")
        module = importlib.import_module(LOADERS[source])
        asyncio.run(module.main(allow_remote=args.allow_remote))


if __name__ == "__main__":
    main()
