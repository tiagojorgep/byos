import json
import os
from typing import Any

from .errors import ApiError


def _headers() -> dict[str, str]:
  return {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": os.environ.get("CORS_ALLOW_ORIGIN", ""),
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  }


def success(data: dict[str, Any], message: str = "Request successful.", status_code: int = 200) -> dict:
  """Build an API Gateway proxy response for a successful request."""
  return {
    "statusCode": status_code,
    "headers": _headers(),
    "body": json.dumps({"data": data, "message": message}),
  }


def error(api_error: ApiError) -> dict:
  """Build an API Gateway proxy response for a handled error."""
  return {
    "statusCode": api_error.status_code,
    "headers": _headers(),
    "body": json.dumps(
      {
        "error": {"code": api_error.code, "details": api_error.details},
        "message": api_error.message,
      }
    ),
  }
