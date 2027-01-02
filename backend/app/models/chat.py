"""
Chat request/response models for the AI orchestration endpoint.
"""

from typing import Optional, List, Dict, Any, Literal
from pydantic import BaseModel, Field


class ChatRequest(BaseModel):
    """User chat query sent to the AI pipeline."""
    query: str = Field(..., min_length=1, max_length=1000)
    session_id: Optional[str] = None
    language: Optional[str] = Field("en", description="Response language: 'en' or 'es'")
    app_context: Optional[Dict[str, Any]] = Field(
        None, description="What the app shows: view, place, filters, open_trail, "
                          "saved_trail_ids, user_location (only if shared). Unknown keys are ignored.")


class TrailReference(BaseModel):
    """A trail referenced in the AI response."""
    name: str
    trail_id: Optional[str] = None
    source: Optional[str] = None
    difficulty: Optional[str] = None
    length_miles: Optional[float] = None
    hidden_fields: List[str] = []  # low-confidence trail: the client hides these numbers
    location: Optional[str] = None
    nearby_city: Optional[str] = None
    distance_from_place_mi: Optional[float] = None


class ChatResponse(BaseModel):
    """AI-generated response to a chat query."""
    answer: str
    route: Optional[str] = None
    trails_referenced: List[TrailReference] = []
    trail_ids: List[str] = []
    weather_context: Optional[str] = None
    session_id: Optional[str] = None
    quality_check: Optional[Dict[str, Any]] = None
    message_id: Optional[str] = None


class ChatFeedback(BaseModel):
    """Thumbs up/down on one assistant message."""
    message_id: str = Field(..., min_length=1, max_length=64)
    session_id: str = Field(..., min_length=1, max_length=64)
    rating: Literal["up", "down"]
    reason: Optional[Literal[
        "wrong_trail", "wrong_facts", "not_helpful", "unsafe", "other"]] = None
    comment: Optional[str] = Field(None, max_length=300)
