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
    OPENAI_CHAT_MODEL: str = os.getenv("OPENAI_CHAT_MODEL", "gpt-4o-mini")
    OPENAI_EMBEDDING_MODEL: str = os.getenv(
        "OPENAI_EMBEDDING_MODEL", "text-embedding-3-small")
    MONGO_DB_NAME: str = os.getenv("MONGO_DB_NAME", "trailblaze")
    CORS_ORIGINS: str = os.getenv(
        "CORS_ORIGINS", "http://localhost:3000")
    ORS_API_KEY: str = os.getenv("ORS_API_KEY", "")


settings = Settings()
