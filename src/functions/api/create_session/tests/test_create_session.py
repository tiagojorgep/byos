import json
from pathlib import Path
from typing import Any

import pytest
from botocore.exceptions import ClientError

from services import database_service, iot_service

FUNCTION_DIR = Path(__file__).resolve().parent.parent
IDENTITY_ID = "us-east-2:11111111-2222-3333-4444-555555555555"
POLICY_NAME = "remote-presentation-test-master"


@pytest.fixture
def main(monkeypatch: pytest.MonkeyPatch, dynamodb_table: Any, load_function: Any) -> Any:
  monkeypatch.setenv("IOT_MASTER_POLICY_NAME", POLICY_NAME)
  monkeypatch.setenv("WEB_BASE_URL", "https://d111.cloudfront.net")
  monkeypatch.setenv("CORS_ALLOW_ORIGIN", "https://d111.cloudfront.net")
  return load_function(FUNCTION_DIR, "main")


@pytest.fixture(autouse=True)
def attached_policies(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
  """Record IoT policy attachments (moto cannot model Cognito identity targets)."""
  calls: list[tuple[str, str]] = []
  monkeypatch.setattr(iot_service, "attach_policy", lambda policy, identity: calls.append((policy, identity)))
  return calls


def _event(body: Any = None, sub: str | None = "user-1") -> dict[str, Any]:
  if body is None:
    body = {"identity_id": IDENTITY_ID, "deck": "intro-v1"}
  claims = {"sub": sub} if sub else {}
  return {
    "body": body if isinstance(body, str) else json.dumps(body),
    "requestContext": {"requestId": "req-1", "authorizer": {"claims": claims}},
  }


def test_creates_session_and_attaches_policy(main: Any, attached_policies: list[tuple[str, str]]) -> None:
  result = main.process_event(_event())

  body = json.loads(result["body"])
  session_id = body["data"]["session_id"]
  assert result["statusCode"] == 201
  assert len(session_id) == main.SESSION_ID_LENGTH
  assert body["data"]["viewer_url"] == f"https://d111.cloudfront.net/p/{session_id}"
  stored = database_service.get_session(session_id)
  assert (stored.deck, stored.owner_id) == ("intro-v1", "user-1")
  assert stored.ttl == body["data"]["expires_at"]
  assert attached_policies == [(POLICY_NAME, IDENTITY_ID)]


def test_rejects_request_without_authenticated_user(main: Any) -> None:
  result = main.process_event(_event(sub=None))

  assert result["statusCode"] == 401


@pytest.mark.parametrize(
  "body",
  [
    {"identity_id": IDENTITY_ID},
    {"identity_id": "not-an-identity", "deck": "intro"},
    {"identity_id": IDENTITY_ID, "deck": "Bad Deck!"},
    {"identity_id": IDENTITY_ID, "deck": "intro", "extra": 1},
    {"identity_id": IDENTITY_ID, "deck": "intro", "session_id": "short"},
    {"identity_id": IDENTITY_ID, "deck": "intro", "session_id": "Bedrock44k"},
    {"identity_id": IDENTITY_ID, "deck": "intro", "session_id": "bedrock-44"},
    "{not json",
  ],
)
def test_rejects_invalid_body(main: Any, body: Any) -> None:
  result = main.process_event(_event(body))

  assert result["statusCode"] == 400
  assert json.loads(result["body"])["error"]["code"] == "BadRequest"


def test_rejects_missing_body(main: Any) -> None:
  event = _event()
  event["body"] = None

  assert main.process_event(event)["statusCode"] == 400


def test_rejects_oversized_body(main: Any) -> None:
  result = main.process_event(_event("x" * (main.MAX_BODY_BYTES + 1)))

  assert result["statusCode"] == 413


def test_retries_on_session_id_collision(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  ids = iter(["aaaaaaaaaa", "aaaaaaaaaa", "bbbbbbbbbb"])
  monkeypatch.setattr(main, "_generate_session_id", lambda: next(ids))
  assert main.process_event(_event())["statusCode"] == 201

  result = main.process_event(_event())

  assert json.loads(result["body"])["data"]["session_id"] == "bbbbbbbbbb"


def test_fails_after_repeated_collisions(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  monkeypatch.setattr(main, "_generate_session_id", lambda: "aaaaaaaaaa")
  assert main.process_event(_event())["statusCode"] == 201

  result = main.process_event(_event())

  assert result["statusCode"] == 500
  assert json.loads(result["body"])["error"]["code"] == "InternalServerError"


def test_unexpected_error_does_not_leak_details(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  def failing_attach(*_: Any) -> None:
    raise ClientError({"Error": {"Code": "AccessDeniedException", "Message": "secret detail"}}, "AttachPolicy")

  monkeypatch.setattr(iot_service, "attach_policy", failing_attach)

  result = main.process_event(_event())

  assert result["statusCode"] == 500
  assert "secret detail" not in result["body"]


def test_handler_delegates_to_main(main: Any, load_function: Any) -> None:
  handler = load_function(FUNCTION_DIR, "handler")

  result = handler.run(_event(), None)

  assert result["statusCode"] == 201


def test_fixed_session_id_gives_a_stable_viewer_url(main: Any, attached_policies: list[tuple[str, str]]) -> None:
  body = {"identity_id": IDENTITY_ID, "deck": "bedrock-44k-en", "session_id": "bedrock44k"}

  first = main.process_event(_event(body))
  second = main.process_event(_event({**body, "deck": "bedrock-44k-pt"}))

  assert (first["statusCode"], second["statusCode"]) == (201, 201)
  for result in (first, second):
    data = json.loads(result["body"])["data"]
    assert data["session_id"] == "bedrock44k"
    assert data["viewer_url"] == "https://d111.cloudfront.net/p/bedrock44k"
  assert database_service.get_session("bedrock44k").deck == "bedrock-44k-pt"
  assert len(attached_policies) == 2


def test_fixed_session_id_of_another_presenter_is_rejected(main: Any) -> None:
  body = {"identity_id": IDENTITY_ID, "deck": "intro-v1", "session_id": "bedrock44k"}
  assert main.process_event(_event(body, sub="user-1"))["statusCode"] == 201

  result = main.process_event(_event(body, sub="user-2"))

  assert result["statusCode"] == 409
  assert json.loads(result["body"])["error"]["code"] == "Conflict"
  assert database_service.get_session("bedrock44k").owner_id == "user-1"
