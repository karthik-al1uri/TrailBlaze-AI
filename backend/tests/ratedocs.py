"""Read the rate-limit counters (per-client documents plus one totals document per day)."""

from datetime import datetime, timezone

from backend.app.database import get_db


def _today() -> str:
    return f"{datetime.now(timezone.utc):%Y-%m-%d}"


async def group_counts(group: str) -> dict:
    """{client key: count} for a group on today's date (llm groups and own groups alike)."""
    coll = get_db()["rate_limits"]
    prefix = f"llm:{_today()}:{group}:" if group in ("assistant", "auto") else f"{group}:{_today()}:"
    out = {}
    async for d in coll.find({"_id": {"$regex": "^" + prefix}}):
        out[d["_id"][len(prefix):]] = d["count"]
    return out


async def llm_view():
    """None when nothing was counted today, else
    {"total", "auto_total", "ips": {group: {key: count}}} (the old single-document shape)."""
    coll = get_db()["rate_limits"]
    tot = await coll.find_one({"_id": f"llm_total:{_today()}"})
    ips = {g: c for g in ("assistant", "auto") if (c := await group_counts(g))}
    if tot is None and not ips:
        return None
    tot = tot or {}
    return {"total": tot.get("total", 0), "auto_total": tot.get("auto_total", 0), "ips": ips}
