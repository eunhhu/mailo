#!/bin/bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

echo "=== Building mailo ==="

# Build frontend
echo "-> Building frontend..."
cd "$PROJECT_DIR/frontend"
bun install --frozen-lockfile 2>/dev/null || bun install
bun run build

# Build backend (single binary)
echo "-> Building backend..."
cd "$PROJECT_DIR"
bun install --frozen-lockfile 2>/dev/null || bun install
bun build src/index.ts --compile --outfile mailo-server
if [ "$(uname)" = "Darwin" ]; then
	# Bun leaves its own signature stale after embedding the bundle, and macOS kills the process for it.
	codesign --force --sign - mailo-server
fi

echo "=== Build complete ==="
echo "Binary:  $PROJECT_DIR/mailo-server"
echo "Web app: $PROJECT_DIR/frontend/dist (keep it next to the binary, or set MAILO_DIST_DIR)"
