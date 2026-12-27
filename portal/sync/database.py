"""Access to the Cloudflare D1 database through wrangler, local or remote."""

import json
import os
import subprocess
import tempfile
from pathlib import Path

PORTAL = Path(__file__).resolve().parent.parent
NAME = "eethal-portal"


class DatabaseError(Exception):
    pass


class WranglerDatabase:
    def __init__(self, target: str, persist_to: Path | None = None):
        self.flags = [f"--{target}"]
        if persist_to:
            self.flags += ["--persist-to", str(persist_to)]

    def _run(self, *args: str) -> str:
        wrangler = PORTAL / "node_modules" / ".bin" / "wrangler"
        if not wrangler.exists():
            raise DatabaseError("wrangler is missing; run 'npm install' in portal/")
        env = {**os.environ, "WRANGLER_SEND_METRICS": "false", "WRANGLER_HIDE_BANNER": "true", "CI": "1"}
        result = subprocess.run([str(wrangler), "d1", *args, *self.flags], cwd=PORTAL, env=env,
                                capture_output=True, text=True, timeout=300)
        if result.returncode:
            raise DatabaseError((result.stderr + result.stdout).strip()[-2000:])
        return result.stdout

    def migrate(self) -> None:
        self._run("migrations", "apply", NAME)

    def read(self, queries: dict[str, str]) -> dict[str, list[dict]]:
        output = self._run("execute", NAME, "--json", "--command", "; ".join(queries.values()))
        return dict(zip(queries, (part["results"] for part in json.loads(output)), strict=True))

    def write(self, statements: list[str]) -> None:
        """Run every statement, or none of them if one fails."""
        # The file holds student names, so it is private and always deleted.
        with tempfile.TemporaryDirectory(prefix="eethal-sync-") as folder:
            path = Path(folder) / "changes.sql"
            path.write_text("\n".join(statements), encoding="utf-8")
            self._run("execute", NAME, "--yes", "--file", str(path))
