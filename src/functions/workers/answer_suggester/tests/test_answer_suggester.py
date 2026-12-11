import json
from pathlib import Path
from typing import Any

import pytest
from botocore.exceptions import ClientError

from models import Session
from services import database_service

FUNCTION_DIR = Path(__file__).resolve().parent.parent
SESSION_ID = "bedrock44k"


class FakeBedrock:
  def __init__(self, tool_input: dict[str, Any] | None = None, error: Exception | None = None) -> None:
    self.tool_input = tool_input
    self.error = error
    self.calls: list[dict[str, Any]] = []

  def converse(self, **kwargs: Any) -> dict[str, Any]:
    self.calls.append(kwargs)
    if self.error:
      raise self.error
    content = [{"toolUse": {"toolUseId": "t1", "name": "suggest_answer", "input": self.tool_input}}] if self.tool_input is not None else [{"text": "hi"}]
    return {"output": {"message": {"content": content}}, "usage": {"inputTokens": 10, "outputTokens": 5}}


class FakeIotData:
  def __init__(self) -> None:
    self.messages: list[tuple[str, dict[str, Any]]] = []

  def publish(self, topic: str, qos: int, payload: bytes) -> None:
    self.messages.append((topic, json.loads(payload)))


@pytest.fixture
def main(dynamodb_table: Any, load_function: Any) -> Any:
  database_service.create_session(Session(session_id=SESSION_ID, deck="bedrock-44k-en", owner_id="user-1", ttl=1))
  module = load_function(FUNCTION_DIR, "main")
  module._clients["iot-data"] = FakeIotData()
  return module


def _event(**overrides: Any) -> dict[str, Any]:
  return {"id": "q1w2e3r4", "text": "How do you handle Bedrock throttling?", "session_id": SESSION_ID, **overrides}


GOOD = {
  "language": "Spanish",
  "question_en": "How do you handle Bedrock throttling?",
  "question_pt": "Como vocês lidam com throttling no Bedrock?",
  "answer": "We queue photos in SQS and retry with backoff.",
  "answer_pt": "Enfileiramos as fotos no SQS e repetimos com backoff.",
  "key_points_pt": ["SQS absorve picos"],
  "key_points": ["SQS absorbs peaks", "retry with jitter"],
  "slides": [8, 9],
  "grounded": "talk",
  "speaker": "Matheus",
}


def test_publishes_a_suggestion_for_the_presenter(main: Any) -> None:
  bedrock = FakeBedrock(GOOD)
  main._clients["bedrock-runtime"] = bedrock
  assert main.process_event(_event()) == {"status": "ok"}
  topic, payload = main._clients["iot-data"].messages[0]
  assert topic == f"presentation/{SESSION_ID}/suggestion"
  assert payload["question_id"] == "q1w2e3r4" and payload["status"] == "ok"
  assert payload["speaker"] == "Matheus" and payload["slides"] == [8, 9]
  assert payload["language"] == "Spanish" and payload["question_pt"].startswith("Como")
  assert payload["answer_pt"].startswith("Enfileiramos") and payload["key_points_pt"] == ["SQS absorve picos"]
  call = bedrock.calls[0]
  # The talk material is sent as cached system context; the question goes in the user turn, tagged
  assert any("talk_material" in block.get("text", "") for block in call["system"])
  assert call["system"][-1] == {"cachePoint": {"type": "default"}}
  assert call["messages"][0]["content"][0]["text"] == "<question>\nHow do you handle Bedrock throttling?\n</question>"
  assert call["toolConfig"]["toolChoice"] == {"tool": {"name": "suggest_answer"}}


def test_model_output_is_cleaned(main: Any) -> None:
  cleaned = main.clean_suggestion(
    {"answer": "x" * 2000, "key_points": ["a", 3, "b", "c", "d"], "slides": [2, 2, True, 0, 500, 3], "grounded": "maybe", "speaker": "Bob"}
  )
  assert len(cleaned["answer"]) == main.MAX_ANSWER_LENGTH and cleaned["answer"].endswith("…")
  assert cleaned["key_points"] == ["a", "b", "c"]
  assert cleaned["slides"] == [2, 3]
  assert cleaned["grounded"] == "none" and cleaned["speaker"] == "Any" and cleaned["caveat"] == ""
  # Translations are optional for the model and default to empty
  assert cleaned["answer_pt"] == "" and cleaned["question_pt"] == "" and cleaned["key_points_pt"] == []


def test_malformed_questions_are_ignored_without_calling_the_model(main: Any) -> None:
  main._clients["bedrock-runtime"] = bedrock = FakeBedrock(GOOD)
  for event in (_event(session_id="BAD"), _event(id="x"), _event(text=""), _event(text="x" * 501), _event(text="   "), {"text": "hi"}):
    assert main.process_event(event) == {"status": "ignored"}
  assert bedrock.calls == [] and main._clients["iot-data"].messages == []


def test_unknown_sessions_and_spent_budgets_do_not_call_the_model(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  main._clients["bedrock-runtime"] = bedrock = FakeBedrock(GOOD)
  assert main.process_event(_event(session_id="zzzzzzzzzz")) == {"status": "limit"}
  monkeypatch.setenv("MAX_SUGGESTIONS_PER_SESSION", "2")
  assert [main.process_event(_event())["status"] for _ in range(3)] == ["ok", "ok", "limit"]
  assert len(bedrock.calls) == 2
  assert main._clients["iot-data"].messages[-1][1] == {"question_id": "q1w2e3r4", "status": "limit"}


def test_model_errors_tell_the_presenter_no_suggestion_is_coming(main: Any) -> None:
  error = ClientError({"Error": {"Code": "ThrottlingException", "Message": "slow down"}}, "Converse")
  for bedrock in (FakeBedrock(error=error), FakeBedrock(None)):
    main._clients["bedrock-runtime"] = bedrock
    assert main.process_event(_event()) == {"status": "unavailable"}
  assert main._clients["iot-data"].messages[-1][1] == {"question_id": "q1w2e3r4", "status": "unavailable"}


def test_other_database_errors_are_raised(main: Any) -> None:
  class Broken:
    def update_item(self, **kwargs: Any) -> None:
      raise ClientError({"Error": {"Code": "ProvisionedThroughputExceededException"}}, "UpdateItem")

  main._clients["dynamodb"] = Broken()
  with pytest.raises(ClientError):
    main.reserve_suggestion(SESSION_ID)


def test_knowledge_is_shared_by_language_versions_and_unknown_decks_have_none(main: Any) -> None:
  english = main.knowledge_for("bedrock-44k-en")
  assert english and english == main.knowledge_for("bedrock-44k-pt")
  assert "Slide 1" in english
  assert main.knowledge_for("intro-v1") is None
  assert main.knowledge_for("../etc") is None


def test_questions_without_material_still_get_general_guidance(main: Any) -> None:
  main._clients["bedrock-runtime"] = bedrock = FakeBedrock({**GOOD, "grounded": "none"})
  main.ask_model("What is IAM?", None)
  assert "no material" in bedrock.calls[0]["system"][-1]["text"]


def test_iot_data_client_uses_the_account_endpoint(main: Any, monkeypatch: pytest.MonkeyPatch) -> None:
  class FakeIot:
    def describe_endpoint(self, endpointType: str) -> dict[str, str]:
      assert endpointType == "iot:Data-ATS"
      return {"endpointAddress": "abc-ats.iot.us-east-2.amazonaws.com"}

  main._clients.pop("iot-data")
  main._clients["iot"] = FakeIot()
  client = main._iot_data()
  assert client.meta.endpoint_url == "https://abc-ats.iot.us-east-2.amazonaws.com"


def test_handler_delegates_to_main(main: Any, load_function: Any) -> None:
  handler = load_function(FUNCTION_DIR, "handler")
  assert handler.run({"text": "x"}, None) == {"status": "ignored"}
