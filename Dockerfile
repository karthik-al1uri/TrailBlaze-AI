FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080

WORKDIR /app

# Install dependencies
COPY requirements-deploy.txt .
# The base image's setuptools has known advisories (fixed in 84.1.0).
RUN pip install --no-cache-dir --upgrade "setuptools>=84.1.0" \
 && pip install --no-cache-dir -r requirements-deploy.txt

# Copy only what runtime needs (includes ai/index/)
COPY backend/ ./backend/
COPY ai/ ./ai/

# Precompile app bytecode (PYTHONDONTWRITEBYTECODE=1 at runtime) to cut cold-start imports
RUN python -m compileall -q backend ai

# Non-root user
RUN useradd --system --uid 10001 --no-create-home appuser \
 && chown -R appuser /app
USER appuser

EXPOSE 8080

# Shell form via sh -c so $PORT expands (Cloud Run sets PORT)
CMD ["sh", "-c", "exec python -m uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT}"]
