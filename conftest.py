import importlib
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import boto3
import pytest
from moto import mock_aws

TABLE_NAME = "remote-presentation-test"


@pytest.fixture(autouse=True)
def aws_environment(monkeypatch: pytest.MonkeyPatch) -> None:
  """Fake credentials and application settings shared by all tests."""
  for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"):
    monkeypatch.setenv(name, "testing")
  monkeypatch.setenv("AWS_DEFAULT_REGION", "us-east-2")
  monkeypatch.setenv("REGION", "us-east-2")
  monkeypatch.setenv("TABLE_NAME", TABLE_NAME)
  monkeypatch.setenv("APP_NAME", "remote-presentation")
  monkeypatch.setenv("ENVIRONMENT", "dev")
  monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "test-function")


@pytest.fixture
def aws_mock(aws_environment: None) -> Iterator[None]:
  """Run the test against moto and reset cached boto3 clients."""
  from services import database_service, iot_service

  with mock_aws():
    database_service._client = None
    iot_service._client = None
    yield
    database_service._client = None
    iot_service._client = None


@pytest.fixture
def dynamodb_table(aws_mock: None) -> Any:
  client = boto3.client("dynamodb", region_name="us-east-2")
  client.create_table(
    TableName=TABLE_NAME,
    BillingMode="PAY_PER_REQUEST",
    AttributeDefinitions=[
      {"AttributeName": "pk", "AttributeType": "S"},
      {"AttributeName": "sk", "AttributeType": "S"},
    ],
    KeySchema=[
      {"AttributeName": "pk", "KeyType": "HASH"},
      {"AttributeName": "sk", "KeyType": "RANGE"},
    ],
  )
  return client


@pytest.fixture
def load_function() -> Callable[[Path, str], ModuleType]:
  """Import 'main' or 'handler' from a function folder.

  Every function has modules with the same names, so the module cache is
  cleared before each import to avoid cross-function collisions.
  """

  def _load(function_dir: Path, module_name: str) -> ModuleType:
    for name in ("main", "handler"):
      sys.modules.pop(name, None)
    sys.path.insert(0, str(function_dir))
    try:
      return importlib.import_module(module_name)
    finally:
      sys.path.remove(str(function_dir))

  return _load
