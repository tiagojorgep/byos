from dataclasses import dataclass, field
from datetime import datetime, timezone


def _now_iso() -> str:
  return datetime.now(timezone.utc).isoformat()


@dataclass
class BaseModel:
  created_at: str = field(default_factory=_now_iso)
  updated_at: str = field(default_factory=_now_iso)

  def touch(self) -> None:
    self.updated_at = _now_iso()

  def _base_dynamo_fields(self) -> dict[str, str]:
    return {"created_at": self.created_at, "updated_at": self.updated_at}

  @staticmethod
  def _parse_audit_fields(item: dict) -> dict[str, str]:
    return {
      "created_at": item.get("created_at", ""),
      "updated_at": item.get("updated_at", ""),
    }
