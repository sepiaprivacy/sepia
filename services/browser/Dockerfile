# Broker Hub browser service: Browser Use + Playwright Chromium behind POST /fill on :8790.
# Build from this directory:  docker build -t brokerhub-browser services/browser
# Run:  docker run --rm -p 8790:8790 --shm-size=1g -e OPENROUTER_API_KEY -e BROWSER_MODEL brokerhub-browser

# Official Playwright image: Ubuntu 24.04 (Python 3.12), Chromium and every system library it needs, user pwuser.
# Its Playwright version must match the `playwright` pin in pyproject.toml so the bundled browsers line up.
FROM mcr.microsoft.com/playwright/python:v1.65.3-noble

COPY --from=ghcr.io/astral-sh/uv:0.7.3 /uv /usr/local/bin/uv

ENV PYTHONUNBUFFERED=1 \
    UV_PYTHON_DOWNLOADS=never \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    IN_DOCKER=true \
    BROWSER_HEADLESS=true \
    BROWSER_EXECUTABLE_PATH=/usr/local/bin/chromium \
    ANONYMIZED_TELEMETRY=false \
    BROWSER_USE_CLOUD_SYNC=false \
    BROWSER_USE_DISABLE_EXTENSIONS=1 \
    HOME=/home/pwuser

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

# The image already has Chromium and its system dependencies; install-deps re-asserts them in case the base changes,
# `install chromium` is a no-op when the bundled build matches the pinned playwright. Then point a stable path at the
# Chromium binary (Browser Use does not look in /ms-playwright by itself).
RUN /app/.venv/bin/playwright install-deps chromium \
 && /app/.venv/bin/playwright install chromium \
 && CHROME="$(find /ms-playwright -path '*chromium-*' -type f -name chrome -perm -u+x | grep -v headless | head -n1)" \
 && test -n "$CHROME" && ln -sf "$CHROME" /usr/local/bin/chromium \
 && chmod -R a+rX /ms-playwright \
 && rm -rf /var/lib/apt/lists/*

COPY app ./app
RUN chown -R pwuser:pwuser /app

USER pwuser
EXPOSE 8790

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python3 -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8790/health', timeout=4).status == 200 else 1)"

CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8790"]
