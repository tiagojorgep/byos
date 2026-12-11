#!/usr/bin/env bash
# Builds the helpers layer into src/layers/helpers/.build/python.
#
# The layer contains the shared source packages (models, services, utils) and the
# runtime dependencies from requirements.txt, installed as ARM64 / Python 3.14
# wheels so the build does not depend on the host OS. The script is idempotent:
# the build directory is recreated on every run.
#
# Usage: scripts/build_layer.sh

set -euo pipefail

# ANSI colors
RED=$'\033[0;31m'
YELLOW=$'\033[0;33m'
GREEN=$'\033[0;32m'
RESET=$'\033[0m'

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LAYER_DIR="${ROOT_DIR}/src/layers/helpers"
SOURCE_DIR="${LAYER_DIR}/python"
BUILD_DIR="${LAYER_DIR}/.build/python"
LOG_DIR="${ROOT_DIR}/logs"
LOG_FILE="${LOG_DIR}/build_layer_$(date +%Y%m%d_%H%M%S).log"
PYTHON_BIN="${PYTHON_BIN:-python3.14}"

mkdir -p "${LOG_DIR}"

log() {
  # Print to the terminal and append a plain copy to the log file
  printf '%s\n' "$1"
  printf '%s %s\n' "$(date +%Y-%m-%dT%H:%M:%S)" "$1" | sed $'s/\033\\[[0-9;]*m//g' >> "${LOG_FILE}"
}

fail() {
  log "${RED}ERROR: $1${RESET}"
  exit 1
}

# Validate prerequisites before doing any work
command -v "${PYTHON_BIN}" > /dev/null 2>&1 || fail "${PYTHON_BIN} not found. Set PYTHON_BIN to a Python 3.14 interpreter."
[[ -f "${SOURCE_DIR}/requirements.txt" ]] || fail "Missing ${SOURCE_DIR}/requirements.txt"
for package in models services utils; do
  [[ -d "${SOURCE_DIR}/${package}" ]] || fail "Missing source package: ${package}"
done

log "Building layer into ${BUILD_DIR}"
rm -rf "${LAYER_DIR}/.build"
mkdir -p "${BUILD_DIR}"

# Shared source packages
for package in models services utils; do
  cp -R "${SOURCE_DIR}/${package}" "${BUILD_DIR}/${package}"
done

# Dependencies as Lambda-compatible wheels (no compilation on the host)
"${PYTHON_BIN}" -m pip install \
  --quiet \
  --requirement "${SOURCE_DIR}/requirements.txt" \
  --platform manylinux2014_aarch64 \
  --platform manylinux_2_28_aarch64 \
  --only-binary=:all: \
  --python-version 3.14 \
  --implementation cp \
  --target "${BUILD_DIR}" >> "${LOG_FILE}" 2>&1 || fail "pip install failed. See ${LOG_FILE}"

# Drop caches and tooling that Lambda does not need
find "${BUILD_DIR}" -type d -name "__pycache__" -prune -exec rm -rf {} +
rm -rf "${BUILD_DIR}/bin"

SIZE="$(du -sh "${BUILD_DIR}" | cut -f1)"
log "${GREEN}Layer built (${SIZE}). Log: ${LOG_FILE}${RESET}"
