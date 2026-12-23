# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.13-slim-bookworm AS runtime
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    WORKBENCH_DATABASE=/app/data/history.db WORKBENCH_FRONTEND=/app/frontend/dist
WORKDIR /app
COPY backend/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir --only-binary=:all: -r requirements.txt \
    && groupadd --gid 10001 workbench \
    && useradd --uid 10001 --gid 10001 --no-create-home workbench \
    && install -d -m 0700 -o 10001 -g 10001 /app/data
COPY backend/app ./backend/app
COPY --from=frontend /build/dist ./frontend/dist
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD ["python", "-c", "from http.client import HTTPConnection; from os import getenv; host = next(name.strip() for name in getenv('WORKBENCH_ALLOWED_HOSTS', 'localhost,127.0.0.1,::1').split(',') if name.strip()); conn = HTTPConnection('127.0.0.1', 8080, timeout=2); conn.request('GET', '/api/health', headers={'Host': f'[{host}]' if ':' in host else host}); raise SystemExit(conn.getresponse().status != 200)"]
CMD ["python", "-m", "uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8080", "--no-access-log", "--no-server-header", "--no-proxy-headers", "--limit-concurrency", "24", "--timeout-keep-alive", "3", "--timeout-graceful-shutdown", "8"]
