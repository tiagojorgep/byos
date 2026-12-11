import re
import time
from typing import Any

from models import ClientPresence, PresenceStatus
from services import database_service
from utils import logger
from utils.errors import BadRequestError
from utils.validation import validate_payload

# Viewer client ids are "viewer-{session_id}-{random suffix}"
VIEWER_CLIENT_ID = re.compile(r"^viewer-(?P<session_id>[a-z0-9]{10})-[A-Za-z0-9]{1,32}$")
MAX_ATTEMPTS = 3
CLIENT_RECORD_TTL_SECONDS = 7 * 86400

EVENT_SCHEMA: dict[str, Any] = {
  "type": "object",
  "required": ["clientId", "eventType", "timestamp"],
  "properties": {
    "clientId": {"type": "string", "maxLength": 128},
    "eventType": {"enum": [status.value for status in PresenceStatus]},
    "timestamp": {"type": "integer", "minimum": 0},
  },
}

log = logger.get_logger("presence_tracker")


def decide_deltas(
  previous: ClientPresence | None, new_status: PresenceStatus, event_ts: int
) -> tuple[int, int] | None:
  """Return (online_delta, connections_delta), or None when the event must be ignored.

  IoT Core lifecycle events can be duplicated or out of order. The event with the
  highest timestamp is the source of truth: every newer event is stored (even when
  the status does not change) so that older events arriving later are rejected.
  Duplicates share the same timestamp and are rejected too.

  Every newer "connected" event is a real connection, even when the matching
  "disconnected" has not arrived yet, so it always counts towards total_connections.
  """
  if previous is not None and event_ts <= previous.last_event_ts:
    return None
  was_online = previous is not None and previous.status == PresenceStatus.CONNECTED
  is_online = new_status == PresenceStatus.CONNECTED
  return int(is_online) - int(was_online), int(is_online)


def _build_updated(
  previous: ClientPresence | None, session_id: str, client_id: str, status: PresenceStatus, event_ts: int
) -> ClientPresence:
  extra = {"created_at": previous.created_at} if previous else {}
  updated = ClientPresence(
    session_id=session_id,
    client_id=client_id,
    status=status,
    last_event_ts=event_ts,
    ttl=int(time.time()) + CLIENT_RECORD_TTL_SECONDS,
    **extra,
  )
  updated.touch()
  return updated


def process_event(event: dict[str, Any]) -> dict[str, str]:
  logger.set_trace_id()
  try:
    validate_payload(event, EVENT_SCHEMA)
  except BadRequestError as error:
    log.error("Invalid presence event", extra={"context": error.details})
    return {"status": "invalid"}

  match = VIEWER_CLIENT_ID.match(event["clientId"])
  if match is None:
    # Presenter and unrelated clients also emit lifecycle events
    return {"status": "ignored"}

  session_id = match.group("session_id")
  client_id = event["clientId"]
  new_status = PresenceStatus(event["eventType"])
  event_ts = event["timestamp"]

  for _ in range(MAX_ATTEMPTS):
    previous = database_service.get_client_presence(session_id, client_id)
    deltas = decide_deltas(previous, new_status, event_ts)
    if deltas is None:
      log.debug(
        "Duplicate or stale event skipped",
        extra={"context": {"session_id": session_id, "client_id": client_id, "status": new_status}},
      )
      return {"status": "skipped"}

    online_delta, connections_delta = deltas
    updated = _build_updated(previous, session_id, client_id, new_status, event_ts)
    try:
      database_service.apply_presence_change(previous, updated, online_delta, connections_delta)
    except database_service.PresenceConflictError:
      if database_service.get_session(session_id) is None:
        log.warning("Presence event for unknown session", extra={"context": {"session_id": session_id}})
        return {"status": "unknown_session"}
      continue

    if online_delta > 0:
      database_service.update_peak_online(session_id)
    log.info(
      "Presence updated",
      extra={
        "context": {
          "session_id": session_id,
          "client_id": client_id,
          "status": new_status,
          "online_delta": online_delta,
        }
      },
    )
    return {"status": "applied"}

  raise RuntimeError(f"Presence update kept conflicting for session {session_id}")
