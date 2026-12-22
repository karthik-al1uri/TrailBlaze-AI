FROM python:3.11-slim

WORKDIR /app

# Install dependencies
COPY requirements-deploy.txt .
# The base image's setuptools has known advisories (fixed in 84.1.0).
RUN pip install --no-cache-dir --upgrade "setuptools>=84.1.0" \
 && pip install --no-cache-dir -r requirements-deploy.txt

# Copy application code
COPY backend/ ./backend/
COPY ai/ ./ai/

# Expose port
EXPOSE 8000

# Start command
CMD ["python", "-m", "uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8000"]
