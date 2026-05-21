#!/usr/bin/env bash
# Tide Monitor – start the development server
# Usage: ./run.sh [port]
PORT=${1:-8000}
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec "$SCRIPT_DIR/.venv/bin/uvicorn" main:app \
  --host 0.0.0.0 \
  --port "$PORT" \
  --reload \
  --reload-dir "$SCRIPT_DIR"
