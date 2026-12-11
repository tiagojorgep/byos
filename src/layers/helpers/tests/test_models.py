from decimal import Decimal

from models import BaseModel, ClientPresence, PresenceStatus, Session


def test_session_round_trip() -> None:
  session = Session(session_id="abc1234567", deck="intro", owner_id="user-1", ttl=100, peak_online=3)

  item = session.to_dynamo_item()
  restored = Session.from_dynamo_item(item)

  assert item["pk"] == "SESSION#abc1234567"
  assert item["sk"] == "META"
  assert restored == session


def test_session_from_dynamo_casts_decimal_numbers() -> None:
  item = {"session_id": "abc1234567", "ttl": Decimal("10"), "current_online": Decimal("2")}

  session = Session.from_dynamo_item(item)

  assert session.ttl == 10
  assert isinstance(session.current_online, int)


def test_client_presence_round_trip() -> None:
  presence = ClientPresence(
    session_id="abc1234567",
    client_id="viewer-abc1234567-x1",
    status=PresenceStatus.CONNECTED,
    last_event_ts=1700000000000,
    ttl=5,
  )

  item = presence.to_dynamo_item()
  restored = ClientPresence.from_dynamo_item(item)

  assert item["sk"] == "CLIENT#viewer-abc1234567-x1"
  assert item["status"] == "connected"
  assert restored == presence


def test_touch_updates_timestamp() -> None:
  model = BaseModel(updated_at="2020-01-01T00:00:00+00:00")

  model.touch()

  assert model.updated_at != "2020-01-01T00:00:00+00:00"
