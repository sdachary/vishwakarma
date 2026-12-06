# Vishwakarma Provider Agent — Docker image
# Re-tagged from vishwakarma repo as ghcr.io/sdachary/vishwakarma-provider-agent

FROM python:3.12-slim

WORKDIR /app

# Install system dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    nvidia-cuda-toolkit \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
RUN pip install --no-cache-dir aiohttp psutil cryptography pynvml

# Copy agent code
COPY agent/ agent/
COPY executor.py .

# Create non-root user
RUN useradd -m -u 1000 vishwakarma && chown -R vishwakarma:vishwakarma /app
USER vishwakarma

# Environment variables (set at runtime)
ENV VISHAKARMA_API_URL="https://vishwakarma.vayalabs.in"
ENV VISHAKARMA_POLL_INTERVAL="5"
ENV VISHAKARMA_HEARTBEAT_INTERVAL="15"

ENTRYPOINT ["python", "-m", "agent.agent"]