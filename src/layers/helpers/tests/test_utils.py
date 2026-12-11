import json

import pytest
from botocore.stub import Stubber

from services import iot_service
from utils import response
from utils.errors import ApiError, BadRequestError, PayloadTooLargeError
from utils.validation import parse_json_body, validate_payload

SCHEMA = {
  "type": "object",
  "required": ["name"],
  "properties": {"name": {"type": "string"}},
}


def test_parse_json_body_returns_payload() -> None:
  assert parse_json_body('{"name": "a"}', 100) == {"name": "a"}


@pytest.mark.parametrize("raw_body", [None, ""])
def test_parse_json_body_requires_body(raw_body: str | None) -> None:
  with pytest.raises(BadRequestError):
    parse_json_body(raw_body, 100)


def test_parse_json_body_rejects_invalid_json() -> None:
  with pytest.raises(BadRequestError):
    parse_json_body("{not json", 100)


def test_parse_json_body_rejects_large_payload() -> None:
  with pytest.raises(PayloadTooLargeError) as exc_info:
    parse_json_body('{"name": "' + "a" * 200 + '"}', 100)

  assert exc_info.value.details == {"max_bytes": 100}


def test_validate_payload_reports_first_violation() -> None:
  with pytest.raises(BadRequestError) as exc_info:
    validate_payload({"name": 1}, SCHEMA)

  assert exc_info.value.details["field"] == "name"


def test_validate_payload_accepts_valid_payload() -> None:
  validate_payload({"name": "a"}, SCHEMA)


def test_success_response_shape(monkeypatch: pytest.MonkeyPatch) -> None:
  monkeypatch.setenv("CORS_ALLOW_ORIGIN", "https://example.test")

  result = response.success({"id": 1}, message="Created.", status_code=201)

  assert result["statusCode"] == 201
  assert result["headers"]["Access-Control-Allow-Origin"] == "https://example.test"
  assert json.loads(result["body"]) == {"data": {"id": 1}, "message": "Created."}


def test_error_response_shape() -> None:
  result = response.error(BadRequestError(details={"field": "deck"}))

  assert result["statusCode"] == 400
  assert json.loads(result["body"]) == {
    "error": {"code": "BadRequest", "details": {"field": "deck"}},
    "message": "Request contains invalid parameters.",
  }


def test_default_api_error_is_internal_server_error() -> None:
  assert response.error(ApiError())["statusCode"] == 500


def test_attach_policy_binds_policy_to_identity(aws_mock: None) -> None:
  # moto does not support Cognito identities as attach_policy targets, so the client is stubbed
  identity_id = "us-east-2:11111111-2222-3333-4444-555555555555"
  with Stubber(iot_service._get_client()) as stubber:
    stubber.add_response("attach_policy", {}, {"policyName": "master", "target": identity_id})

    iot_service.attach_policy("master", identity_id)

    stubber.assert_no_pending_responses()
