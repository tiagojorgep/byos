import json
from typing import Any

from jsonschema import Draft202012Validator

from .errors import BadRequestError, PayloadTooLargeError


def parse_json_body(raw_body: str | None, max_bytes: int) -> Any:
  """Parse a JSON request body, enforcing a maximum size before parsing."""
  if not raw_body:
    raise BadRequestError("Request body is required.")
  if len(raw_body.encode("utf-8")) > max_bytes:
    raise PayloadTooLargeError(details={"max_bytes": max_bytes})
  try:
    return json.loads(raw_body)
  except json.JSONDecodeError as exc:
    raise BadRequestError("Request body is not valid JSON.") from exc


def validate_payload(payload: Any, schema: dict) -> None:
  """Validate a payload against a JSON schema. Reports only the first violation."""
  error = next(iter(Draft202012Validator(schema).iter_errors(payload)), None)
  if error is not None:
    field = ".".join(str(part) for part in error.absolute_path) or "body"
    raise BadRequestError(details={"field": field, "reason": error.message})
