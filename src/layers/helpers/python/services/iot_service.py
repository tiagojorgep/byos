import os
from typing import Any

import boto3
from botocore.config import Config

_client: Any = None


def _get_client() -> Any:
  global _client
  if _client is None:
    _client = boto3.client(
      "iot",
      region_name=os.environ.get("REGION", "us-east-2"),
      config=Config(
        retries={"mode": "standard", "max_attempts": 3},
        connect_timeout=2,
        read_timeout=5,
      ),
    )
  return _client


def attach_policy(policy_name: str, identity_id: str) -> None:
  """Attach an IoT policy to a Cognito identity. Attaching twice is harmless."""
  _get_client().attach_policy(policyName=policy_name, target=identity_id)
