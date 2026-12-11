import json
from pathlib import Path
from typing import Any

import pytest

from models import Session
from services import database_service

FUNCTION_DIR = Path(__file__).resolve().parent.parent
SESSION_ID = "abcde12345"
OWNER_ID = "user-1"


@pytest.fixture
def main(monkeypatch: pytest.MonkeyPatch, dynamodb_table: Any, load_function: Any) -> Any:
  monkeypatch.setenv("CORS_ALLOW_ORIGIN", "https://d111.cloudfront.net")
  database_service.create_session(
    Session(
      session_id=SESSION_ID,
      deck="intro",
      owner_id=OWNER_ID,
      ttl=1,
      current_online=4,
      peak_online=9,
      total_connections=12,
    )
  )
  return load_function(FUNCTION_DIR, "main")


def _event(session_id: Any = SESSION_ID, sub: str | None = OWNER_ID) -> dict[str, Any]:
  claims = {"sub": sub} if sub else {}
  return {
    "pathParameters": {"session_id": session_id} if session_id is not None else None,
    "requestContext": {"requestId": "req-1", "authorizer": {"claims": claims}},
  }


def test_returns_counters_to_the_owner(main: Any) -> None:
  result = main.process_event(_event())

  assert result["statusCode"] == 200
  assert result["headers"]["Access-Control-Allow-Origin"] == "https://d111.cloudfront.net"
  assert json.loads(result["body"])["data"] == {
    "session_id": SESSION_ID,
    "current_online": 4,
    "peak_online": 9,
    "total_connections": 12,
  }


def test_negative_online_counter_is_reported_as_zero(main: Any) -> None:
  database_service._get_client().update_item(
    TableName="remote-presentation-test",
    Key={"pk": {"S": f"SESSION#{SESSION_ID}"}, "sk": {"S": "META"}},
    UpdateExpression="SET current_online = :value",
    ExpressionAttributeValues={":value": {"N": "-1"}},
  )

  result = main.process_event(_event())

  assert json.loads(result["body"])["data"]["current_online"] == 0


def test_other_owner_gets_not_found(main: Any) -> None:
  result = main.process_event(_event(sub="someone-else"))

  assert result["statusCode"] == 404
  assert json.loads(result["body"])["error"]["code"] == "NotFound"


def test_missing_session_gets_not_found(main: Any) -> None:
  assert main.process_event(_event(session_id="zzzzzzzzzz"))["statusCode"] == 404


@pytest.mark.parametrize("session_id", [None, "short", "UPPERCASE1", "abcde12345/x"])
def test_invalid_session_id_is_rejected(main: Any, session_id: Any) -> None:
  assert main.process_event(_event(session_id=session_id))["statusCode"] == 400


def test_requires_authenticated_user(main: Any) -> None:
  assert main.process_event(_event(sub=None))["statusCode"] == 401


def test_unexpected_error_returns_500(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  def failing_get(_: str) -> None:
    raise RuntimeError("table detail")

  monkeypatch.setattr(database_service, "get_session", failing_get)

  result = main.process_event(_event())

  assert result["statusCode"] == 500
  assert "table detail" not in result["body"]


def test_handler_delegates_to_main(main: Any, load_function: Any) -> None:
  handler = load_function(FUNCTION_DIR, "handler")

  assert handler.run(_event(), None)["statusCode"] == 200
