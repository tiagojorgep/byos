import os
from datetime import datetime, timezone
from typing import Any

import boto3
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.config import Config
from botocore.exceptions import ClientError

from models import ClientPresence, Session

_client: Any = None
_serializer = TypeSerializer()
_deserializer = TypeDeserializer()

CONDITIONAL_CHECK_FAILED = "ConditionalCheckFailedException"
TRANSACTION_CANCELED = "TransactionCanceledException"


class SessionAlreadyExistsError(Exception):
  """Raised when a session id is already taken."""


class SessionOwnedByAnotherUserError(Exception):
  """Raised when a presenter-chosen session id belongs to another presenter."""


class PresenceConflictError(Exception):
  """Raised when a presence update lost a race or targets an unknown session."""


def _get_client() -> Any:
  global _client
  if _client is None:
    _client = boto3.client(
      "dynamodb",
      region_name=os.environ.get("REGION", "us-east-2"),
      config=Config(
        retries={"mode": "standard", "max_attempts": 3},
        connect_timeout=2,
        read_timeout=5,
      ),
    )
  return _client


def _table_name() -> str:
  return os.environ["TABLE_NAME"]


def _serialize_item(item: dict) -> dict:
  """Convert a Python dict to DynamoDB wire format, dropping None and empty strings."""
  return {k: _serializer.serialize(v) for k, v in item.items() if v is not None and v != ""}


def _deserialize_item(item: dict) -> dict:
  """Convert DynamoDB wire format to Python native types."""
  return {k: _deserializer.deserialize(v) for k, v in item.items()}


def _now() -> str:
  return datetime.now(timezone.utc).isoformat()


def _error_code(error: ClientError) -> str:
  return error.response.get("Error", {}).get("Code", "")


# -- Read operations --


def get_session(session_id: str) -> Session | None:
  response = _get_client().get_item(
    TableName=_table_name(),
    Key=_serialize_item({"pk": f"SESSION#{session_id}", "sk": "META"}),
  )
  item = response.get("Item")
  return Session.from_dynamo_item(_deserialize_item(item)) if item else None


def get_client_presence(session_id: str, client_id: str) -> ClientPresence | None:
  # Strongly consistent: the decision to count an event depends on the latest state
  response = _get_client().get_item(
    TableName=_table_name(),
    Key=_serialize_item({"pk": f"SESSION#{session_id}", "sk": f"CLIENT#{client_id}"}),
    ConsistentRead=True,
  )
  item = response.get("Item")
  return ClientPresence.from_dynamo_item(_deserialize_item(item)) if item else None


# -- Write operations --


def create_session(session: Session) -> None:
  try:
    _get_client().put_item(
      TableName=_table_name(),
      Item=_serialize_item(session.to_dynamo_item()),
      ConditionExpression="attribute_not_exists(pk)",
    )
  except ClientError as error:
    if _error_code(error) == CONDITIONAL_CHECK_FAILED:
      raise SessionAlreadyExistsError(session.session_id) from error
    raise


def claim_session(session: Session) -> None:
  """Create the session, or replace it when the same owner already holds the id.

  Used for presenter-chosen session ids, which stay the same across presentations so the
  viewer URL (and a printed QR code) never changes. One conditional PutItem covers both
  cases. Replacing resets the deck, TTL and metrics, so each run starts its own numbers.
  """
  try:
    _get_client().put_item(
      TableName=_table_name(),
      Item=_serialize_item(session.to_dynamo_item()),
      ConditionExpression="attribute_not_exists(pk) OR owner_id = :owner",
      ExpressionAttributeValues=_serialize_item({":owner": session.owner_id}),
    )
  except ClientError as error:
    if _error_code(error) == CONDITIONAL_CHECK_FAILED:
      raise SessionOwnedByAnotherUserError(session.session_id) from error
    raise


def apply_presence_change(
  previous: ClientPresence | None,
  updated: ClientPresence,
  online_delta: int,
  connections_delta: int,
) -> None:
  """Atomically store the client state and adjust the session counters.

  The client write is conditional on the state read by the caller, so a
  concurrent update makes the whole transaction fail with PresenceConflictError.
  """
  if previous is None:
    client_condition = "attribute_not_exists(pk)"
    client_values: dict[str, Any] = {}
  else:
    client_condition = "last_event_ts = :previous_ts"
    client_values = {":previous_ts": previous.last_event_ts}

  try:
    _get_client().transact_write_items(
      TransactItems=[
        {
          "Put": {
            "TableName": _table_name(),
            "Item": _serialize_item(updated.to_dynamo_item()),
            "ConditionExpression": client_condition,
            **({"ExpressionAttributeValues": _serialize_item(client_values)} if client_values else {}),
          }
        },
        {
          "Update": {
            "TableName": _table_name(),
            "Key": _serialize_item({"pk": f"SESSION#{updated.session_id}", "sk": "META"}),
            "UpdateExpression": "SET updated_at = :now ADD current_online :online, total_connections :connections",
            "ConditionExpression": "attribute_exists(pk)",
            "ExpressionAttributeValues": _serialize_item(
              {":now": _now(), ":online": online_delta, ":connections": connections_delta}
            ),
          }
        },
      ]
    )
  except ClientError as error:
    if _error_code(error) == TRANSACTION_CANCELED:
      raise PresenceConflictError(updated.client_id) from error
    raise


def update_peak_online(session_id: str) -> bool:
  """Raise peak_online to current_online when it is higher. Returns True if updated."""
  try:
    _get_client().update_item(
      TableName=_table_name(),
      Key=_serialize_item({"pk": f"SESSION#{session_id}", "sk": "META"}),
      UpdateExpression="SET peak_online = current_online",
      ConditionExpression="current_online > peak_online",
    )
  except ClientError as error:
    if _error_code(error) == CONDITIONAL_CHECK_FAILED:
      return False
    raise
  return True
