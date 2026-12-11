from typing import Any

from main import process_event
from utils import logger

logger.setup()


def run(event: dict[str, Any], context: Any) -> dict[str, str]:
  # Delegate all business logic to main.py
  return process_event(event)
