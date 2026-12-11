"""Structured logs for every boto3 call, using botocore event hooks.

Initialized by logger.setup(). Hooks are registered globally through
botocore's builtin handler list, so every client created afterwards is traced.
HTTP (requests) tracing is intentionally absent: the project makes no HTTP calls yet.
"""

import logging
import time
from typing import Any

from botocore import handlers

LOGGER_NAME = "app.tracer"
CONTEXT_KEY = "_trace"
# Request parameters that identify the target resource, in priority order
TARGET_PARAMETERS = ("TableName", "Bucket", "QueueUrl", "TopicArn", "PolicyName")

_registered = False


def _extract_target(params: dict[str, Any]) -> str:
  for name in TARGET_PARAMETERS:
    if params.get(name):
      return str(params[name])
  # TransactWriteItems carries the table name inside each item
  for item in params.get("TransactItems", []):
    for action in item.values():
      if isinstance(action, dict) and action.get("TableName"):
        return str(action["TableName"])
  return ""


def _split_event_name(event_name: str) -> tuple[str, str]:
  # Event names look like "after-call.dynamodb.GetItem"
  parts = event_name.split(".")
  return (parts[1], parts[2]) if len(parts) >= 3 else ("unknown", "unknown")


def _on_before_parameter_build(params: dict, context: dict, **_: Any) -> None:
  context[CONTEXT_KEY] = {"target": _extract_target(params), "started": 0.0}


def _on_before_call(context: dict, **_: Any) -> None:
  trace = context.setdefault(CONTEXT_KEY, {"target": "", "started": 0.0})
  trace["started"] = time.perf_counter()


def _log(event_name: str, context: dict, status: str, status_code: int | None) -> None:
  trace = context.get(CONTEXT_KEY, {})
  service, operation = _split_event_name(event_name)
  target = f"{service}:{trace['target']}" if trace.get("target") else service
  started = trace.get("started", 0.0)
  duration_ms = round((time.perf_counter() - started) * 1000, 2) if started else None
  level = logging.DEBUG if status == "success" else logging.WARNING
  logging.getLogger(LOGGER_NAME).log(
    level,
    "AWS call",
    extra={
      "context": {
        "target": target,
        "operation": operation,
        "category": "aws",
        "duration_ms": duration_ms,
        "status": status,
        "status_code": status_code,
      }
    },
  )


def _on_after_call(event_name: str, http_response: Any, context: dict, **_: Any) -> None:
  status_code = http_response.status_code
  _log(event_name, context, "success" if status_code < 300 else "error", status_code)


def _on_after_call_error(event_name: str, context: dict, **_: Any) -> None:
  _log(event_name, context, "error", None)


def setup() -> None:
  """Register the botocore hooks once per process."""
  global _registered
  if _registered:
    return
  handlers.BUILTIN_HANDLERS.extend(
    [
      ("before-parameter-build", _on_before_parameter_build),
      ("before-call", _on_before_call),
      ("after-call", _on_after_call),
      ("after-call-error", _on_after_call_error),
    ]
  )
  _registered = True
