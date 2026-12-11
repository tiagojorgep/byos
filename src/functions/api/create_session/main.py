import os
import secrets
import string
import time
from typing import Any

from models import Session
from services import database_service, iot_service
from utils import logger, response
from utils.errors import ApiError, ConflictError, UnauthorizedError
from utils.validation import parse_json_body, validate_payload

MAX_BODY_BYTES = 2048
# 36^10 combinations (about 51 bits): the id is the only secret protecting a session
SESSION_ID_LENGTH = 10
SESSION_ID_ALPHABET = string.ascii_lowercase + string.digits
MAX_ID_ATTEMPTS = 3
SECONDS_PER_DAY = 86400

REQUEST_SCHEMA: dict[str, Any] = {
  "type": "object",
  "required": ["identity_id", "deck"],
  "additionalProperties": False,
  "properties": {
    "identity_id": {"type": "string", "pattern": r"^[a-z]{2}-[a-z]+-\d:[0-9a-f-]{36}$"},
    "deck": {"type": "string", "pattern": r"^[a-z0-9-]{1,64}$"},
    # Optional fixed session id chosen by the presenter, same format as generated ids
    "session_id": {"type": "string", "pattern": r"^[a-z0-9]{10}$"},
  },
}

log = logger.get_logger("create_session")


def _generate_session_id() -> str:
  return "".join(secrets.choice(SESSION_ID_ALPHABET) for _ in range(SESSION_ID_LENGTH))


def _owner_id(event: dict[str, Any]) -> str:
  claims = event.get("requestContext", {}).get("authorizer", {}).get("claims", {})
  owner_id = claims.get("sub")
  if not owner_id:
    raise UnauthorizedError()
  return owner_id


def _ttl() -> int:
  return int(time.time()) + int(os.environ.get("SESSION_TTL_DAYS", "30")) * SECONDS_PER_DAY


def _store_new_session(owner_id: str, deck: str) -> Session:
  ttl = _ttl()
  for _ in range(MAX_ID_ATTEMPTS):
    session = Session(session_id=_generate_session_id(), deck=deck, owner_id=owner_id, ttl=ttl)
    try:
      database_service.create_session(session)
      return session
    except database_service.SessionAlreadyExistsError:
      log.warning("Session id collision, retrying")
  raise RuntimeError("Could not allocate a unique session id")


def _claim_fixed_session(owner_id: str, deck: str, session_id: str) -> Session:
  """Start a session on a presenter-chosen id, so the viewer URL stays the same every time."""
  session = Session(session_id=session_id, deck=deck, owner_id=owner_id, ttl=_ttl())
  try:
    database_service.claim_session(session)
  except database_service.SessionOwnedByAnotherUserError as error:
    raise ConflictError("This session code is used by another presenter.") from error
  return session


def process_event(event: dict[str, Any]) -> dict[str, Any]:
  logger.set_trace_id(event.get("requestContext", {}).get("requestId"))
  try:
    owner_id = _owner_id(event)
    payload = parse_json_body(event.get("body"), MAX_BODY_BYTES)
    validate_payload(payload, REQUEST_SCHEMA)

    # The presenter identity needs the IoT policy before it can publish
    iot_service.attach_policy(os.environ["IOT_MASTER_POLICY_NAME"], payload["identity_id"])
    if "session_id" in payload:
      session = _claim_fixed_session(owner_id, payload["deck"], payload["session_id"])
    else:
      session = _store_new_session(owner_id, payload["deck"])
  except ApiError as api_error:
    log.warning("Request rejected", extra={"context": {"code": api_error.code}})
    return response.error(api_error)
  except Exception:
    log.exception("Unexpected error creating session")
    return response.error(ApiError())

  log.info("Session created", extra={"context": {"session_id": session.session_id, "deck": session.deck}})
  return response.success(
    {
      "session_id": session.session_id,
      "viewer_url": f"{os.environ['WEB_BASE_URL']}/p/{session.session_id}",
      "expires_at": session.ttl,
    },
    message="Session created.",
    status_code=201,
  )
