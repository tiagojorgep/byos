import logging
from collections.abc import Iterator
from typing import Any

import boto3
import pytest
from botocore import handlers
from botocore.exceptions import ClientError

from utils import tracer


class _Collector(logging.Handler):
  def __init__(self) -> None:
    super().__init__(level=logging.DEBUG)
    self.records: list[logging.LogRecord] = []

  def emit(self, record: logging.LogRecord) -> None:
    self.records.append(record)


@pytest.fixture
def traced_records() -> Iterator[list[logging.LogRecord]]:
  saved_handlers = list(handlers.BUILTIN_HANDLERS)
  tracer._registered = False
  collector = _Collector()
  tracer_logger = logging.getLogger(tracer.LOGGER_NAME)
  tracer_logger.addHandler(collector)
  tracer_logger.setLevel(logging.DEBUG)
  tracer.setup()
  yield collector.records
  tracer_logger.removeHandler(collector)
  handlers.BUILTIN_HANDLERS[:] = saved_handlers
  tracer._registered = False


def test_successful_call_is_traced(aws_mock: None, traced_records: list[logging.LogRecord]) -> None:
  client = boto3.session.Session(region_name="us-east-2").client("dynamodb")

  client.list_tables()

  context: dict[str, Any] = traced_records[-1].context
  assert context["category"] == "aws"
  assert context["operation"] == "ListTables"
  assert context["target"] == "dynamodb"
  assert context["status"] == "success"
  assert context["status_code"] == 200
  assert context["duration_ms"] >= 0


def test_failed_call_is_traced_with_table_target(aws_mock: None, traced_records: list[logging.LogRecord]) -> None:
  client = boto3.session.Session(region_name="us-east-2").client("dynamodb")

  with pytest.raises(ClientError):
    client.get_item(TableName="missing", Key={"pk": {"S": "x"}})

  record = traced_records[-1]
  assert record.levelno == logging.WARNING
  assert record.context["target"] == "dynamodb:missing"
  assert record.context["status"] == "error"
  assert record.context["status_code"] == 400


def test_connection_error_is_traced(traced_records: list[logging.LogRecord]) -> None:
  context: dict[str, Any] = {}
  tracer._on_before_parameter_build({"TableName": "t"}, context)
  tracer._on_before_call(context)

  tracer._on_after_call_error("after-call-error.dynamodb.PutItem", context)

  logged = traced_records[-1].context
  assert logged["target"] == "dynamodb:t"
  assert logged["operation"] == "PutItem"
  assert logged["status"] == "error"
  assert logged["status_code"] is None


def test_target_is_read_from_transaction_items() -> None:
  params = {"TransactItems": [{"Put": {"TableName": "orders"}}]}

  assert tracer._extract_target(params) == "orders"


def test_setup_registers_hooks_once() -> None:
  saved_handlers = list(handlers.BUILTIN_HANDLERS)
  tracer._registered = False
  try:
    tracer.setup()
    count = len(handlers.BUILTIN_HANDLERS)
    tracer.setup()

    assert len(handlers.BUILTIN_HANDLERS) == count
  finally:
    handlers.BUILTIN_HANDLERS[:] = saved_handlers
    tracer._registered = False
