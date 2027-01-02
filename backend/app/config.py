"""
Application configuration.
Loads settings from environment variables / .env file.
"""

import os
from pathlib import Path

from dotenv import load_dotenv
from pydantic_settings import BaseSettings

# Load the repository-root .env. Variables already set in the environment
# (for example a local MONGO_URI for development and tests) always win.
ROOT_ENV = Path(__file__).resolve().parents[2] / ".env"
load_dotenv(ROOT_ENV)


class Settings(BaseSettings):
    APP_NAME: str = "TrailBlaze AI"
    APP_VERSION: str = "0.1.0"
    DEBUG: bool = os.environ.get("DEBUG", "false").lower() == "true"

    MONGO_URI: str = os.getenv("MONGO_URI", "")
    OPENAI_API_KEY: str = os.getenv("OPENAI_API_KEY", "")
    OPENAI_CHAT_MODEL: str = os.getenv("OPENAI_CHAT_MODEL", "")  # unused; see ai/llm_config.py
    OPENAI_EMBEDDING_MODEL: str = os.getenv(
        "OPENAI_EMBEDDING_MODEL", "text-embedding-3-small")
    MONGO_DB_NAME: str = os.getenv("MONGO_DB_NAME", "trailblaze")
    CORS_ORIGINS: str = os.getenv(
        "CORS_ORIGINS", "http://localhost:3000")
    ORS_API_KEY: str = os.getenv("ORS_API_KEY", "")

    # Rate limiting for LLM-calling routes (see services/rate_limit.py)
    RATE_LIMIT_ENABLED: bool = os.getenv(
        "RATE_LIMIT_ENABLED", "true").lower() != "false"
    RATE_LIMIT_PER_MINUTE: int = int(os.getenv("RATE_LIMIT_PER_MINUTE", "10"))
    RATE_LIMIT_PER_DAY: int = int(os.getenv("RATE_LIMIT_PER_DAY", "100"))
    # "auto" group: narrate/similar, fired automatically when a trail is opened
    RATE_LIMIT_AUTO_PER_MINUTE: int = int(
        os.getenv("RATE_LIMIT_AUTO_PER_MINUTE", "30"))
    RATE_LIMIT_AUTO_PER_DAY: int = int(
        os.getenv("RATE_LIMIT_AUTO_PER_DAY", "300"))
    # Client error reports (POST /api/client-errors); not part of the LLM cap
    CLIENT_ERRORS_PER_MINUTE: int = int(
        os.getenv("CLIENT_ERRORS_PER_MINUTE", "20"))
    CLIENT_ERRORS_PER_DAY: int = int(os.getenv("CLIENT_ERRORS_PER_DAY", "200"))
    # "Report a problem" (POST /api/feedback); not part of the LLM cap
    FEEDBACK_PER_MINUTE: int = int(os.getenv("FEEDBACK_PER_MINUTE", "5"))
    FEEDBACK_PER_DAY: int = int(os.getenv("FEEDBACK_PER_DAY", "20"))
    LLM_DAILY_CAP: int = int(os.getenv("LLM_DAILY_CAP", "1000"))
    # Daily total for the "auto" group (narrate, similar), also counted in LLM_DAILY_CAP
    LLM_AUTO_DAILY_CAP: int = int(os.getenv("LLM_AUTO_DAILY_CAP", "300"))
    # Cloud Run max instances; the per-process daily fallback (used only while MongoDB is
    # failing) gets each daily cap divided by this
    RATE_LIMIT_MAX_INSTANCES: int = int(os.getenv("RATE_LIMIT_MAX_INSTANCES", "2"))
    # Shared with the Vercel proxy (header x-tb-proxy); when set, forwarding headers
    # are trusted only from requests that carry it. Empty in dev and CI.
    PROXY_SHARED_SECRET: str = os.getenv("PROXY_SHARED_SECRET", "")

    # Accounts (Firebase Auth, Google sign-in only) and AI gating
    FIREBASE_PROJECT_ID: str = os.getenv(
        "FIREBASE_PROJECT_ID", "trailblaze-ai-518501-6a297")
    # comma-separated, case-insensitive; the token must also have email_verified
    ADMIN_EMAILS: str = os.getenv("ADMIN_EMAILS", "")
    USER_AI_DAILY_QUOTA: int = int(os.getenv("USER_AI_DAILY_QUOTA", "30"))
    # Dev only: also show seeded sample reviews (no uid / is_sample) publicly.
    SHOW_SAMPLE_REVIEWS: bool = os.getenv(
        "SHOW_SAMPLE_REVIEWS", "false").lower() == "true"


settings = Settings()
