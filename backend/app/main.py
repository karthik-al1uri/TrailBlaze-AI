"""
TrailBlaze AI — FastAPI Backend Application.

Provides REST API endpoints for:
  - Trail and trailhead data (from MongoDB)
  - Chat (AI orchestration entrypoint)
  - Session management and chat history
  - Itinerary persistence
"""

import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from backend.app.config import settings
from backend.app.database import connect_db, close_db, ensure_indexes
from backend.app.services.ai_service import start_ai_warmup, stop_ai_warmup
from backend.app.services.rate_limit import RateLimitExceeded, rate_limit_handler
from backend.app.services.errors import ApiError, api_error_handler

logger = logging.getLogger(__name__)
from backend.app.routes.health import router as health_router
from backend.app.routes.warmup import router as warmup_router
from backend.app.routes.trails import router as trails_router
from backend.app.routes.trails import trailheads_router
from backend.app.routes.sessions import router as sessions_router
from backend.app.routes.chat import router as chat_router
from backend.app.routes.itineraries import router as itineraries_router
from backend.app.routes.geometry import router as geometry_router
from backend.app.routes.photos import router as photos_router
from backend.app.routes.weather import router as weather_router
from backend.app.routes.conditions import router as conditions_router
from backend.app.routes.reviews import router as reviews_router
from backend.app.routes.isochrone import router as isochrone_router
from backend.app.routes.narrate import router as narrate_router
from backend.app.routes.nps import router as nps_router
from backend.app.routes.sun import router as sun_router
from backend.app.routes.similar import router as similar_router
from backend.app.routes.client_errors import router as client_errors_router
from backend.app.routes.feedback import router as feedback_router
from backend.app.routes.me import router as me_router
from backend.app.routes.admin import router as admin_router
from backend.app.routes.admin_health import router as admin_health_router
from backend.app.logging_setup import install_logging


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage startup/shutdown events."""
    await connect_db()
    try:
        await ensure_indexes()
    except Exception as exc:  # never block startup on an index
        logger.warning('ensure_indexes failed: %s', type(exc).__name__)
    # Warm the AI stack in the background; uvicorn serves immediately.
    start_ai_warmup()
    try:
        yield
    finally:
        await stop_ai_warmup()
        await close_db()


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description="AI-powered outdoor guidance platform for Colorado trails",
    lifespan=lifespan,
)

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS.split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Response compression. add_middleware prepends, so the LAST one added is the
# outermost. GZip is added after CORS so it wraps CORS: CORS adds its headers
# to the response first, then GZip compresses only the body (headers are kept,
# Vary: Accept-Encoding is added). Responses under 1000 bytes are left as-is.
app.add_middleware(GZipMiddleware, minimum_size=1000)

# Register routes
app.add_exception_handler(RateLimitExceeded, rate_limit_handler)
app.add_exception_handler(ApiError, api_error_handler)
install_logging(app)  # JSON logs, request log line, 500 handler (outermost middleware)

app.include_router(health_router)
app.include_router(warmup_router)
app.include_router(trails_router)
app.include_router(trailheads_router)
app.include_router(sessions_router)
app.include_router(chat_router)
app.include_router(itineraries_router)
app.include_router(geometry_router)
app.include_router(photos_router)
app.include_router(weather_router)
app.include_router(conditions_router)
app.include_router(reviews_router)
app.include_router(isochrone_router)
app.include_router(narrate_router)
app.include_router(nps_router)
app.include_router(sun_router)
app.include_router(similar_router)
app.include_router(client_errors_router)
app.include_router(feedback_router)
app.include_router(me_router)
app.include_router(admin_router)
app.include_router(admin_health_router)
