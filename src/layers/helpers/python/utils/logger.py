"""Structured JSON logging with a per-thread trace id.

Call setup() once at module level (cold start) in every handler.
"""

import json
import logging
import os
import sys
import threading
import uuid
from datetime import datetime, timezone

from . import tracer

ROOT_LOGGER_NAME = "app"
PRODUCTION_ENVIRONMENT = "prod"

_local = threading.local()
_configured = False


class JsonFormatter(logging.Formatter):
  """Format log records as single-line JSON documents."""

  def format(self, record: logging.LogRecord) -> str:
    payload: dict = {
      "timestamp": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(),
      "app": os.environ.get("APP_NAME", "remote-presentation"),
      "environment": os.environ.get("ENVIRONMENT", "dev"),
      "function_name": os.environ.get("AWS_LAMBDA_FUNCTION_NAME", "local"),
      "trace_id": get_trace_id(),
      "level": record.levelname,
      "message": record.getMessage(),
    }
    context = getattr(record, "context", None)
    if context:
      payload["context"] = context
    if record.exc_info:
      payload["exception"] = self.formatException(record.exc_info)
    return json.dumps(payload, default=str)


def _level_for_environment() -> int:
  # Debug logs are never enabled in production
  environment = os.environ.get("ENVIRONMENT", "dev")
  return logging.INFO if environment == PRODUCTION_ENVIRONMENT else logging.DEBUG


def setup() -> None:
  """Configure the JSON logger and AWS call tracing. Safe to call more than once."""
  global _configured
  if _configured:
    return
  handler = logging.StreamHandler(sys.stdout)
  handler.setFormatter(JsonFormatter())
  root = logging.getLogger(ROOT_LOGGER_NAME)
  root.handlers = [handler]
  root.setLevel(_level_for_environment())
  root.propagate = False
  tracer.setup()
  _configured = True


def set_trace_id(trace_id: str | None = None) -> str:
  """Set the trace id for the current thread. Generates one when not provided."""
  value = trace_id or uuid.uuid4().hex
  _local.trace_id = value
  return value


def get_trace_id() -> str:
  return getattr(_local, "trace_id", "")


def get_logger(name: str | None = None) -> logging.Logger:
  full_name = f"{ROOT_LOGGER_NAME}.{name}" if name else ROOT_LOGGER_NAME
  return logging.getLogger(full_name)
