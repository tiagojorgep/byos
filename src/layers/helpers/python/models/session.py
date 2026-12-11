from dataclasses import dataclass

from .base import BaseModel


@dataclass
class Session(BaseModel):
  """A presentation session and its presence metrics.

  DynamoDB mapping:
    PK: SESSION#{session_id}
    SK: META
  """

  session_id: str = ""
  deck: str = ""
  owner_id: str = ""
  ttl: int = 0
  current_online: int = 0
  peak_online: int = 0
  total_connections: int = 0

  def to_dynamo_item(self) -> dict:
    """Serialize to a DynamoDB item dict (Python native types)."""
    return {
      "pk": f"SESSION#{self.session_id}",
      "sk": "META",
      "entity_type": "session",
      "session_id": self.session_id,
      "deck": self.deck,
      "owner_id": self.owner_id,
      "ttl": self.ttl,
      "current_online": self.current_online,
      "peak_online": self.peak_online,
      "total_connections": self.total_connections,
      **self._base_dynamo_fields(),
    }

  @staticmethod
  def from_dynamo_item(item: dict) -> "Session":
    """Deserialize from a DynamoDB item dict (Python native types)."""
    return Session(
      session_id=item.get("session_id", ""),
      deck=item.get("deck", ""),
      owner_id=item.get("owner_id", ""),
      ttl=int(item.get("ttl", 0)),
      current_online=int(item.get("current_online", 0)),
      peak_online=int(item.get("peak_online", 0)),
      total_connections=int(item.get("total_connections", 0)),
      **BaseModel._parse_audit_fields(item),
    )
