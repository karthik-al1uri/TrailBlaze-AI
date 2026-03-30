"""
Application configuration.
Loads settings from environment variables / .env file.
"""

import os

from dotenv import load_dotenv

# Load .env from ai/ directory (shared secrets)
_env_path = os.path.join(os.path.dirname(__file__), "..", "..", "ai", ".env")
load_dotenv(_env_path)


class Settings:
    APP_NAME: str = "TrailBlaze AI"
    APP_VERSION: str = "0.1.0"
    DEBUG: bool = os.environ.get("DEBUG", "false").lower() == "true"

    MONGO_URI: str = os.environ.get("MONGO_URI", "mongodb://localhost:27017")
    MONGO_DB_NAME: str = os.environ.get("MONGO_DB_NAME", "trailblaze")

    OPENAI_API_KEY: str = os.environ.get("OPENAI_API_KEY", "")

    # CORS origins (comma-separated)
    CORS_ORIGINS: list = os.environ.get(
        "CORS_ORIGINS", "http://localhost:3000,http://localhost:8000"
    ).split(",")


settings = Settings()
