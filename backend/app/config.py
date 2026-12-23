import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Config:
    database: Path
    frontend: Path
    allowed_hosts: frozenset[str] = frozenset({"localhost", "127.0.0.1", "::1"})
    max_request_bytes: int = 8 * 1024 * 1024
    body_timeout_seconds: float = 10

    @classmethod
    def from_env(cls) -> "Config":
        root = Path(__file__).resolve().parents[2]
        raw_hosts = os.environ.get("WORKBENCH_ALLOWED_HOSTS", "localhost,127.0.0.1,::1")
        hosts = frozenset(host.strip().lower() for host in raw_hosts.split(",") if host.strip())
        request_bytes = int(os.environ.get("WORKBENCH_MAX_REQUEST_BYTES", 8 * 1024 * 1024))
        if not hosts or request_bytes < 1024 or request_bytes > 64 * 1024 * 1024:
            raise ValueError("Invalid Workbench host or request size configuration")
        return cls(
            database=Path(os.environ.get("WORKBENCH_DATABASE", root / "data" / "history.db")),
            frontend=Path(os.environ.get("WORKBENCH_FRONTEND", root / "frontend" / "dist")),
            allowed_hosts=hosts,
            max_request_bytes=request_bytes,
        )
