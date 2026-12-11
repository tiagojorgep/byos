from typing import Any

import pytest

from models import ClientPresence, PresenceStatus, Session
from services import database_service

SESSION_ID = "abc1234567"
CLIENT_ID = "viewer-abc1234567-x1"


def _presence(status: PresenceStatus, ts: int) -> ClientPresence:
  return ClientPresence(session_id=SESSION_ID, client_id=CLIENT_ID, status=status, last_event_ts=ts, ttl=1)


@pytest.fixture
def stored_session(dynamodb_table: Any) -> Session:
  session = Session(session_id=SESSION_ID, deck="intro", owner_id="user-1", ttl=1)
  database_service.create_session(session)
  return session


def test_create_and_get_session(stored_session: Session) -> None:
  loaded = database_service.get_session(SESSION_ID)

  assert loaded == stored_session


def test_get_session_returns_none_when_missing(dynamodb_table: Any) -> None:
  assert database_service.get_session("missing") is None


def test_create_session_rejects_duplicate(stored_session: Session) -> None:
  with pytest.raises(database_service.SessionAlreadyExistsError):
    database_service.create_session(stored_session)


def test_apply_presence_change_updates_client_and_counters(stored_session: Session) -> None:
  database_service.apply_presence_change(None, _presence(PresenceStatus.CONNECTED, 10), 1, 1)

  session = database_service.get_session(SESSION_ID)
  client = database_service.get_client_presence(SESSION_ID, CLIENT_ID)
  assert (session.current_online, session.total_connections) == (1, 1)
  assert client.status == PresenceStatus.CONNECTED
  assert client.last_event_ts == 10


def test_apply_presence_change_fails_for_unknown_session(dynamodb_table: Any) -> None:
  with pytest.raises(database_service.PresenceConflictError):
    database_service.apply_presence_change(None, _presence(PresenceStatus.CONNECTED, 10), 1, 1)

  assert database_service.get_client_presence(SESSION_ID, CLIENT_ID) is None


def test_apply_presence_change_detects_concurrent_update(stored_session: Session) -> None:
  first = _presence(PresenceStatus.CONNECTED, 10)
  database_service.apply_presence_change(None, first, 1, 1)
  stale_previous = _presence(PresenceStatus.CONNECTED, 5)

  with pytest.raises(database_service.PresenceConflictError):
    database_service.apply_presence_change(stale_previous, _presence(PresenceStatus.DISCONNECTED, 20), -1, 0)

  assert database_service.get_session(SESSION_ID).current_online == 1


def test_apply_presence_change_with_previous_state(stored_session: Session) -> None:
  first = _presence(PresenceStatus.CONNECTED, 10)
  database_service.apply_presence_change(None, first, 1, 1)

  database_service.apply_presence_change(first, _presence(PresenceStatus.DISCONNECTED, 20), -1, 0)

  assert database_service.get_session(SESSION_ID).current_online == 0


def test_update_peak_online_only_raises_peak(stored_session: Session) -> None:
  database_service.apply_presence_change(None, _presence(PresenceStatus.CONNECTED, 10), 1, 1)

  assert database_service.update_peak_online(SESSION_ID) is True
  assert database_service.update_peak_online(SESSION_ID) is False
  assert database_service.get_session(SESSION_ID).peak_online == 1


def test_claim_session_creates_a_new_session(dynamodb_table: Any) -> None:
  session = Session(session_id="bedrock44k", deck="intro", owner_id="user-1", ttl=1)

  database_service.claim_session(session)

  assert database_service.get_session("bedrock44k") == session


def test_claim_session_restarts_the_owners_session(dynamodb_table: Any) -> None:
  first = Session(session_id="bedrock44k", deck="intro", owner_id="user-1", ttl=1, peak_online=40, total_connections=90)
  database_service.claim_session(first)
  again = Session(session_id="bedrock44k", deck="other", owner_id="user-1", ttl=2)

  database_service.claim_session(again)

  stored = database_service.get_session("bedrock44k")
  assert (stored.deck, stored.ttl, stored.peak_online, stored.total_connections) == ("other", 2, 0, 0)


def test_claim_session_rejects_another_owner(dynamodb_table: Any) -> None:
  database_service.claim_session(Session(session_id="bedrock44k", deck="intro", owner_id="user-1", ttl=1))

  with pytest.raises(database_service.SessionOwnedByAnotherUserError):
    database_service.claim_session(Session(session_id="bedrock44k", deck="intro", owner_id="user-2", ttl=1))

  assert database_service.get_session("bedrock44k").owner_id == "user-1"
