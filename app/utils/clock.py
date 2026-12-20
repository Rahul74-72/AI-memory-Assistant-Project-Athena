"""UTC timestamps compatible with existing SQLite DateTime columns."""
from datetime import datetime, timezone


def utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None)
