import json
import os
from datetime import datetime, timezone
from pathlib import Path

from homeassistant.components.http.config import (
    HTTP_STORAGE_SCHEMA,
    STORAGE_MINOR_VERSION,
    STORAGE_VERSION,
)

config = Path("/config")

# The UI owns these files, so they are only ever created.
for name, body in (("automations.yaml", "[]\n"), ("scripts.yaml", ""), ("scenes.yaml", "")):
    if not (config / name).exists():
        (config / name).write_text(body)

# Seeded as stored settings: a YAML `http:` block is only a trial that reverts after 5 minutes.
store = config / ".storage" / "http"
if not store.exists():
    stable = HTTP_STORAGE_SCHEMA({
        "server_port": 8123,
        "use_x_forwarded_for": True,
        "trusted_proxies": [os.environ["POD_CIDR"]],
        # Every NetBird peer arrives as the router pod, so one ban would lock out all of them.
        "ip_ban_enabled": False,
    })
    stable.update(created_at=datetime.now(timezone.utc).isoformat(), error=None, error_message=None)
    store.parent.mkdir(exist_ok=True)
    draft = store.with_suffix(".tmp")
    draft.touch(mode=0o600)
    draft.write_text(json.dumps({
        "version": STORAGE_VERSION,
        "minor_version": STORAGE_MINOR_VERSION,
        "key": "http",
        "data": {"stable": stable, "pending": None, "yaml_migration_done": True},
    }))
    draft.rename(store)
