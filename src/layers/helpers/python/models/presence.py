from dataclasses import dataclass

from .base import BaseModel
from .enums import PresenceStatus


@dataclass
class ClientPresence(BaseModel):
  """Last known connection state of one viewer client.

  Used to make presence counting idempotent: IoT Core lifecycle events can be
  duplicated or delivered out of order, so only newer, state-changing events count.

  DynamoDB mapping:
    PK: SESSION#{session_id}
    SK: CLIENT#{client_id}
  """

  session_id: str = ""
  client_id: str = ""
  status: str = PresenceStatus.DISCONNECTED
  last_event_ts: int = 0
  ttl: int = 0

  def to_dynamo_item(self) -> dict:
    """Serialize to a DynamoDB item dict (Python native types)."""
    return {
      "pk": f"SESSION#{self.session_id}",
      "sk": f"CLIENT#{self.client_id}",
      "entity_type": "client_presence",
      "session_id": self.session_id,
      "client_id": self.client_id,
      "status": str(self.status),
      "last_event_ts": self.last_event_ts,
      "ttl": self.ttl,
      **self._base_dynamo_fields(),
    }

  @staticmethod
  def from_dynamo_item(item: dict) -> "ClientPresence":
    """Deserialize from a DynamoDB item dict (Python native types)."""
    return ClientPresence(
      session_id=item.get("session_id", ""),
      client_id=item.get("client_id", ""),
      status=item.get("status", PresenceStatus.DISCONNECTED),
      last_event_ts=int(item.get("last_event_ts", 0)),
      ttl=int(item.get("ttl", 0)),
      **BaseModel._parse_audit_fields(item),
    )
