import json
import logging
from collections.abc import Iterator

import pytest

from utils import logger


@pytest.fixture(autouse=True)
def reset_logger() -> Iterator[None]:
  root = logging.getLogger(logger.ROOT_LOGGER_NAME)
  logger._configured = False
  yield
  root.handlers = []
  root.propagate = True
  root.setLevel(logging.NOTSET)
  logger._configured = False
  logger.set_trace_id("")


def test_logs_are_structured_json(capsys: pytest.CaptureFixture[str]) -> None:
  logger.setup()
  logger.set_trace_id("trace-1")

  logger.get_logger("unit").info("hello", extra={"context": {"user_id": "u1"}})

  entry = json.loads(capsys.readouterr().out)
  assert entry["message"] == "hello"
  assert entry["level"] == "INFO"
  assert entry["trace_id"] == "trace-1"
  assert entry["app"] == "remote-presentation"
  assert entry["environment"] == "dev"
  assert entry["function_name"] == "test-function"
  assert entry["context"] == {"user_id": "u1"}
  assert "timestamp" in entry


def test_exception_is_included(capsys: pytest.CaptureFixture[str]) -> None:
  logger.setup()

  try:
    raise ValueError("boom")
  except ValueError:
    logger.get_logger().exception("failed")

  entry = json.loads(capsys.readouterr().out)
  assert "ValueError: boom" in entry["exception"]


def test_debug_enabled_outside_production(capsys: pytest.CaptureFixture[str]) -> None:
  logger.setup()

  logger.get_logger().debug("details")

  assert json.loads(capsys.readouterr().out)["level"] == "DEBUG"


def test_debug_disabled_in_production(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
  monkeypatch.setenv("ENVIRONMENT", "prod")
  logger.setup()

  logger.get_logger().debug("details")
  logger.get_logger().info("visible")

  lines = capsys.readouterr().out.strip().splitlines()
  assert [json.loads(line)["message"] for line in lines] == ["visible"]


def test_setup_is_idempotent() -> None:
  logger.setup()
  logger.setup()

  assert len(logging.getLogger(logger.ROOT_LOGGER_NAME).handlers) == 1


def test_trace_id_is_generated_when_missing() -> None:
  generated = logger.set_trace_id()

  assert generated == logger.get_trace_id()
  assert len(generated) == 32
