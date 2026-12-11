from typing import Any

from services import database_service
from utils import logger, response
from utils.errors import ApiError, NotFoundError, UnauthorizedError
from utils.validation import validate_payload

PATH_SCHEMA: dict[str, Any] = {
  "type": "object",
  "required": ["session_id"],
  "properties": {"session_id": {"type": "string", "pattern": r"^[a-z0-9]{10}$"}},
}

log = logger.get_logger("get_session_stats")


def _owner_id(event: dict[str, Any]) -> str:
  claims = event.get("requestContext", {}).get("authorizer", {}).get("claims", {})
  owner_id = claims.get("sub")
  if not owner_id:
    raise UnauthorizedError()
  return owner_id


def process_event(event: dict[str, Any]) -> dict[str, Any]:
  logger.set_trace_id(event.get("requestContext", {}).get("requestId"))
  try:
    owner_id = _owner_id(event)
    path_parameters = event.get("pathParameters") or {}
    validate_payload(path_parameters, PATH_SCHEMA)
    session = database_service.get_session(path_parameters["session_id"])
    # Sessions owned by someone else are reported as missing so their existence is not leaked
    if session is None or session.owner_id != owner_id:
      raise NotFoundError("Session not found.")
  except ApiError as api_error:
    log.warning("Request rejected", extra={"context": {"code": api_error.code}})
    return response.error(api_error)
  except Exception:
    log.exception("Unexpected error reading session stats")
    return response.error(ApiError())

  return response.success(
    {
      "session_id": session.session_id,
      "current_online": max(session.current_online, 0),
      "peak_online": session.peak_online,
      "total_connections": session.total_connections,
    }
  )
