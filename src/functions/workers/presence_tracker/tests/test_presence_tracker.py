from pathlib import Path
from typing import Any

import pytest

from models import ClientPresence, PresenceStatus, Session
from services import database_service

FUNCTION_DIR = Path(__file__).resolve().parent.parent
SESSION_ID = "abc1234567"
CLIENT_ID = "viewer-abc1234567-x1"


@pytest.fixture
def main(dynamodb_table: Any, load_function: Any) -> Any:
  database_service.create_session(Session(session_id=SESSION_ID, deck="intro", owner_id="user-1", ttl=1))
  return load_function(FUNCTION_DIR, "main")


def _event(event_type: str, ts: int, client_id: str = CLIENT_ID) -> dict[str, Any]:
  return {"clientId": client_id, "eventType": event_type, "timestamp": ts}


def _session() -> Session:
  session = database_service.get_session(SESSION_ID)
  assert session is not None
  return session


@pytest.mark.parametrize(
  ("previous_status", "previous_ts", "new_status", "event_ts", "expected"),
  [
    (None, 0, PresenceStatus.CONNECTED, 10, (1, 1)),
    (None, 0, PresenceStatus.DISCONNECTED, 10, (0, 0)),
    (PresenceStatus.CONNECTED, 10, PresenceStatus.DISCONNECTED, 20, (-1, 0)),
    (PresenceStatus.DISCONNECTED, 10, PresenceStatus.CONNECTED, 20, (1, 1)),
    (PresenceStatus.CONNECTED, 10, PresenceStatus.CONNECTED, 20, (0, 1)),
    (PresenceStatus.DISCONNECTED, 10, PresenceStatus.DISCONNECTED, 20, (0, 0)),
    (PresenceStatus.CONNECTED, 20, PresenceStatus.DISCONNECTED, 10, None),
    (PresenceStatus.CONNECTED, 20, PresenceStatus.DISCONNECTED, 20, None),
  ],
)
def test_decide_deltas(
  main: Any,
  previous_status: PresenceStatus | None,
  previous_ts: int,
  new_status: PresenceStatus,
  event_ts: int,
  expected: tuple[int, int] | None,
) -> None:
  previous = (
    ClientPresence(session_id=SESSION_ID, client_id=CLIENT_ID, status=previous_status, last_event_ts=previous_ts)
    if previous_status
    else None
  )

  assert main.decide_deltas(previous, new_status, event_ts) == expected


def test_connect_updates_counters_and_peak(main: Any) -> None:
  assert main.process_event(_event("connected", 10)) == {"status": "applied"}
  assert main.process_event(_event("connected", 11, "viewer-abc1234567-x2")) == {"status": "applied"}

  session = _session()
  assert (session.current_online, session.peak_online, session.total_connections) == (2, 2, 2)


def test_disconnect_keeps_peak(main: Any) -> None:
  main.process_event(_event("connected", 10))
  main.process_event(_event("disconnected", 20))

  session = _session()
  assert (session.current_online, session.peak_online, session.total_connections) == (0, 1, 1)


def test_reconnect_counts_a_new_connection(main: Any) -> None:
  for event_type, ts in (("connected", 10), ("disconnected", 20), ("connected", 30)):
    main.process_event(_event(event_type, ts))

  session = _session()
  assert (session.current_online, session.total_connections) == (1, 2)


def test_duplicate_event_is_skipped(main: Any) -> None:
  main.process_event(_event("connected", 10))

  assert main.process_event(_event("connected", 10)) == {"status": "skipped"}
  assert _session().current_online == 1


def test_out_of_order_events_net_to_zero(main: Any) -> None:
  # The disconnect arrives before the connect that preceded it
  main.process_event(_event("disconnected", 20))

  assert main.process_event(_event("connected", 10)) == {"status": "skipped"}
  assert _session().current_online == 0


@pytest.mark.parametrize(
  "arrival_order",
  [
    # Timestamps: connect 10, disconnect 20, reconnect 30, disconnect 40
    [("connected", 10), ("disconnected", 20), ("disconnected", 40), ("connected", 30)],
    [("connected", 10), ("connected", 30), ("disconnected", 20), ("disconnected", 40)],
    [("disconnected", 40), ("connected", 30), ("disconnected", 20), ("connected", 10)],
    [("connected", 10), ("connected", 30), ("disconnected", 40), ("disconnected", 20)],
  ],
)
def test_any_arrival_order_ends_offline(main: Any, arrival_order: list[tuple[str, int]]) -> None:
  for event_type, ts in arrival_order:
    main.process_event(_event(event_type, ts))

  client = database_service.get_client_presence(SESSION_ID, CLIENT_ID)
  assert _session().current_online == 0
  assert (client.status, client.last_event_ts) == (PresenceStatus.DISCONNECTED, 40)


def test_non_viewer_client_is_ignored(main: Any) -> None:
  result = main.process_event(_event("connected", 10, "master-abc1234567"))

  assert result == {"status": "ignored"}
  assert _session().current_online == 0


@pytest.mark.parametrize(
  "event",
  [
    {},
    {"clientId": CLIENT_ID, "eventType": "subscribed", "timestamp": 1},
    {"clientId": CLIENT_ID, "eventType": "connected", "timestamp": "now"},
  ],
)
def test_invalid_event_is_rejected(main: Any, event: dict[str, Any]) -> None:
  assert main.process_event(event) == {"status": "invalid"}


def test_unknown_session_is_ignored(main: Any) -> None:
  result = main.process_event(_event("connected", 10, "viewer-zzzzzzzzzz-x1"))

  assert result == {"status": "unknown_session"}


def test_gives_up_after_repeated_conflicts(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  def always_conflict(*_: Any) -> None:
    raise database_service.PresenceConflictError(CLIENT_ID)

  monkeypatch.setattr(database_service, "apply_presence_change", always_conflict)

  with pytest.raises(RuntimeError):
    main.process_event(_event("connected", 10))


def test_handler_delegates_to_main(main: Any, load_function: Any) -> None:
  handler = load_function(FUNCTION_DIR, "handler")

  assert handler.run(_event("connected", 10), None) == {"status": "applied"}
