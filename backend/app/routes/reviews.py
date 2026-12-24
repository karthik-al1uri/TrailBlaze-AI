"""User reviews and trip reports for trails.

Public reads only return reviews written by a signed-in user (`uid` present),
not seeded samples (`is_sample`) and not hidden by an admin. Responses never
contain the reviewer's uid, name or email.
"""

from datetime import date, datetime, timezone
from typing import Literal, Optional

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, field_validator

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.services.auth import optional_user, require_user
from backend.app.services.errors import ApiError, not_found
from backend.app.services.timefmt import iso_utc
from backend.app.services.trail_lookup import resolve_trail, trail_ref_filter

router = APIRouter(prefix="/api/reviews", tags=["reviews"])

CONDITION_TAGS = ("dry", "muddy", "snow", "icy", "wet_crossings",
                  "downed_trees", "overgrown", "crowded", "bugs")
ACCURACY_KEYS = ("length", "difficulty", "conditions")
ACCURACY_VALUES = ("accurate", "inaccurate", "not_sure")

VALID_DIFFICULTY_FELT = [
    "Easier than expected",
    "As expected",
    "Harder than expected",
]

Accuracy = Optional[Literal["accurate", "inaccurate", "not_sure"]]
Tag = Literal["dry", "muddy", "snow", "icy", "wet_crossings",
              "downed_trees", "overgrown", "crowded", "bugs"]


class AccuracyIn(BaseModel):
    length: Accuracy = None
    difficulty: Accuracy = None
    conditions: Accuracy = None


class ReviewUpdate(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    title: Optional[str] = Field(None, max_length=80)
    body: Optional[str] = Field(None, max_length=1000)
    hike_date: Optional[str] = None
    difficulty_felt: Optional[str] = None
    condition_tags: Optional[list[Tag]] = None
    accuracy: Optional[AccuracyIn] = None

    @field_validator("hike_date")
    @classmethod
    def _check_date(cls, v):
        if not v:
            return None
        try:
            d = date.fromisoformat(v)
        except ValueError:
            raise ValueError("hike_date must be YYYY-MM-DD")
        if len(v) != 10 or d > datetime.now(timezone.utc).date():
            raise ValueError("hike_date must be a past or present YYYY-MM-DD date")
        return v


class ReviewCreate(ReviewUpdate):
    trail_name: str
    trail_id: Optional[str] = None


class ReportBody(BaseModel):
    reason: Optional[str] = Field(None, max_length=200)


def _check_felt(value: Optional[str]) -> None:
    if value and value not in VALID_DIFFICULTY_FELT:
        raise HTTPException(
            status_code=400,
            detail=f"difficulty_felt must be one of: {VALID_DIFFICULTY_FELT}",
        )


def _fields(r: ReviewUpdate) -> dict:
    acc = r.accuracy.model_dump(exclude_none=True) if r.accuracy else {}
    return {
        "rating": r.rating,
        "title": r.title or "",
        "body": r.body or "",
        "hike_date": r.hike_date or "",
        "difficulty_felt": r.difficulty_felt or "",
        "condition_tags": list(dict.fromkeys(r.condition_tags or [])),
        "accuracy": acc,
    }


def _public(doc: dict, uid: Optional[str], with_trail: bool = False) -> dict:
    created = doc.get("reported_at")
    out = {
        "id": str(doc["_id"]),
        "rating": doc.get("rating", 0),
        "title": doc.get("title", ""),
        "body": doc.get("body", ""),
        "hike_date": doc.get("hike_date", ""),
        "difficulty_felt": doc.get("difficulty_felt", ""),
        "condition_tags": doc.get("condition_tags", []),
        "accuracy": doc.get("accuracy", {}),
        "created_at": iso_utc(created) if created else None,
        "updated_at": iso_utc(doc["updated_at"]) if doc.get("updated_at") else
        (iso_utc(created) if created else None),
        "mine": bool(uid) and doc.get("uid") == uid,
    }
    if with_trail:
        out["trail_id"] = doc.get("trail_id")
        out["trail_name"] = doc.get("trail_name")
    return out


def public_filter() -> dict:
    """Mongo filter for reviews that may be shown to everyone."""
    f: dict = {"hidden": {"$ne": True}}
    if not settings.SHOW_SAMPLE_REVIEWS:
        f["uid"] = {"$exists": True, "$ne": None}
        f["is_sample"] = {"$ne": True}
    return f


def _oid(review_id: str) -> ObjectId:
    try:
        return ObjectId(review_id)
    except (InvalidId, TypeError):
        raise not_found("Review not found.")


async def _owned(review_id: str, uid: str) -> dict:
    doc = await get_db().reviews.find_one({"_id": _oid(review_id), "uid": uid})
    if not doc:
        raise not_found("Review not found.")
    return doc


def accuracy_counts(reviews: list[dict]) -> dict:
    counts = {k: {v: 0 for v in ACCURACY_VALUES} for k in ACCURACY_KEYS}
    for r in reviews:
        for k, v in (r.get("accuracy") or {}).items():
            if k in counts and v in counts[k]:
                counts[k][v] += 1
    return counts


async def _fetch_sentiment_summary(db, trail_ref: str):
    trail_doc = await resolve_trail(db, trail_ref, {"_id": 0, "sentiment_summary": 1})
    return trail_doc.get("sentiment_summary") if trail_doc else None


@router.post("", status_code=201)
async def submit_review(review: ReviewCreate, user: dict = Depends(require_user)):
    _check_felt(review.difficulty_felt)
    db = get_db()
    trail = await resolve_trail(
        db, review.trail_id or review.trail_name, {"_id": 0, "trail_id": 1, "name": 1}
    )
    if not trail or not trail.get("trail_id"):
        raise not_found("Trail not found.")
    trail_id = trail["trail_id"]
    if await db.reviews.find_one({"uid": user["uid"], "trail_id": trail_id}, {"_id": 1}):
        raise ApiError(409, "review_exists",
                       "You already reviewed this trail. Edit your review instead.")
    now = datetime.now(timezone.utc)
    doc = {
        "trail_id": trail_id,
        "trail_name": trail.get("name") or review.trail_name,
        "uid": user["uid"],
        **_fields(review),
        "report_count": 0,
        "reported_by": [],
        "hidden": False,
        "is_sample": False,
        "reported_at": now,
        "updated_at": now,
    }
    result = await db.reviews.insert_one(doc)
    doc["_id"] = result.inserted_id
    return _public(doc, user["uid"], with_trail=True)


@router.put("/{review_id}")
async def update_review(review_id: str, review: ReviewUpdate,
                        user: dict = Depends(require_user)):
    _check_felt(review.difficulty_felt)
    await _owned(review_id, user["uid"])
    doc = await get_db().reviews.find_one_and_update(
        {"_id": _oid(review_id), "uid": user["uid"]},
        {"$set": {**_fields(review), "updated_at": datetime.now(timezone.utc)}},
        return_document=True)
    return _public(doc, user["uid"], with_trail=True)


@router.delete("/{review_id}", status_code=204)
async def delete_review(review_id: str, user: dict = Depends(require_user)):
    await _owned(review_id, user["uid"])
    await get_db().reviews.delete_one({"_id": _oid(review_id), "uid": user["uid"]})
    return Response(status_code=204)


@router.post("/{review_id}/report")
async def report_review(review_id: str, body: ReportBody = ReportBody(),
                        user: dict = Depends(require_user)):
    db = get_db()
    doc = await db.reviews.find_one({"_id": _oid(review_id)}, {"uid": 1})
    if not doc:
        raise not_found("Review not found.")
    if doc.get("uid") == user["uid"]:
        raise ApiError(400, "own_review", "You can't report your own review.")
    # idempotent per uid: only the first report from this user counts
    await db.reviews.update_one(
        {"_id": doc["_id"], "reported_by": {"$ne": user["uid"]}},
        {"$addToSet": {"reported_by": user["uid"]}, "$inc": {"report_count": 1},
         "$set": {"last_report_reason": (body.reason or "")[:200]}})
    return {"reported": True}


@router.get("/{trail_ref}")
async def get_reviews(
    trail_ref: str,
    limit: int = Query(10, ge=1, le=50),
    sort: str = Query("newest"),
    user: Optional[dict] = Depends(optional_user),
):
    db = get_db()
    sort_dir = -1 if sort == "newest" else 1
    query = {"$and": [await trail_ref_filter(db, trail_ref), public_filter()]}
    reviews = (
        await db.reviews.find(query)
        .sort("reported_at", sort_dir)
        .limit(limit)
        .to_list(limit)
    )
    uid = user["uid"] if user else None
    return [_public(r, uid) for r in reviews]


@router.get("/{trail_ref}/summary")
async def get_review_summary(trail_ref: str):
    db = get_db()
    query = {"$and": [await trail_ref_filter(db, trail_ref), public_filter()]}
    reviews = await db.reviews.find(query).to_list(None)
    sentiment_summary = await _fetch_sentiment_summary(db, trail_ref)
    accuracy = accuracy_counts(reviews)

    total = len(reviews)
    if total == 0:
        return {
            "average_rating": 0,
            "total_reviews": 0,
            "rating_breakdown": {1: 0, 2: 0, 3: 0, 4: 0, 5: 0},
            "difficulty_breakdown": {
                "easier": 0,
                "as_expected": 0,
                "harder": 0,
            },
            "accuracy": accuracy,
            "sentiment_summary": sentiment_summary,
        }

    rating_breakdown = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
    difficulty_breakdown = {"easier": 0, "as_expected": 0, "harder": 0}
    total_rating = 0

    for r in reviews:
        rating = r.get("rating", 0)
        total_rating += rating
        if rating in rating_breakdown:
            rating_breakdown[rating] += 1

        felt = r.get("difficulty_felt", "")
        if felt == "Easier than expected":
            difficulty_breakdown["easier"] += 1
        elif felt == "As expected":
            difficulty_breakdown["as_expected"] += 1
        elif felt == "Harder than expected":
            difficulty_breakdown["harder"] += 1

    return {
        "average_rating": round(total_rating / total, 1),
        "total_reviews": total,
        "rating_breakdown": rating_breakdown,
        "difficulty_breakdown": difficulty_breakdown,
        "accuracy": accuracy,
        "sentiment_summary": sentiment_summary,
    }
