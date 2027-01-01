"""User feedback ("Report a problem", POST /api/feedback).

Stores only the fields below plus `created_at` (UTC) and `status: "new"`. No IP,
user agent, cookies, headers, email or session id is stored. There is no TTL:
the owner reads these in MongoDB (collection `feedback`) and deletes them by hand.
"""

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator

from backend.app.database import get_db
from backend.app.logging_setup import log_event
from backend.app.routes.client_errors import sanitize_page
from backend.app.services.rate_limit import feedback_rate_limit

router = APIRouter(prefix="/api/feedback", tags=["feedback"])


class FeedbackReport(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    page: str = Field(default="/", max_length=300)
    trail_id: Optional[str] = Field(default=None, max_length=100)
    viewport: str = Field(default="", max_length=20)
    app_version: str = Field(default="", max_length=40)

    @field_validator("message", mode="before")
    @classmethod
    def _trim(cls, v):
        # trim before the length checks so whitespace-only messages are rejected
        return v.strip() if isinstance(v, str) else v

    @field_validator("page")
    @classmethod
    def _strip_query(cls, v: str) -> str:
        return sanitize_page(v)


@router.post("", status_code=201, dependencies=[Depends(feedback_rate_limit())])
async def submit_feedback(body: FeedbackReport) -> dict:
    doc = body.model_dump(mode="json")
    doc["created_at"] = datetime.now(timezone.utc)
    doc["status"] = "new"
    res = await get_db().feedback.insert_one(doc)
    # Metric line for the user_reports alert: id and kind only, never the message text.
    log_event("user_report_created", feedback_id=str(res.inserted_id), kind="report_problem")
    return {"ok": True}
