#!/usr/bin/env python3
"""
Local preview & live auto-sync server for RaatNama FM.
Serves static files AND real-time /api/videos + /api/health endpoints with zero dependencies.
Usage: python scripts/dev_server.py [port]
"""

from __future__ import annotations

import json
import mimetypes
import os
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_youtube  # noqa: E402

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/svg+xml", ".svg")

_cache_lock = threading.Lock()
_cached_payload: dict | None = None
_cached_at: float = 0.0
CACHE_TTL_SECONDS = 60.0


def get_live_payload(force_refresh: bool = False) -> dict:
    global _cached_payload, _cached_at
    now = time.monotonic()
    with _cache_lock:
        if not force_refresh and _cached_payload is not None and (now - _cached_at) < CACHE_TTL_SECONDS:
            return _cached_payload
    payload = sync_youtube.build_payload(prefer_api=True)
    with _cache_lock:
        _cached_payload = payload
        _cached_at = time.monotonic()
    return payload


class RaatNamaHandler(SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/videos":
            force = "refresh=1" in parsed.query
            payload = get_live_payload(force_refresh=force)
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store" if force else "public, max-age=60")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/health":
            info = {
                "ok": True,
                "service": "raatnama-fm-local-dev",
                "channelId": sync_youtube.CHANNEL_ID,
                "apiMode": "youtube-data-api-v3+rss" if os.environ.get("YOUTUBE_API_KEY") else "youtube-rss-zero-key",
            }
            body = json.dumps(info).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        return super().do_GET()

    def log_message(self, fmt: str, *args: object) -> None:
        print(f"[RaatNama] {self.address_string()} - {fmt % args}")


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4173
    handler = partial(RaatNamaHandler, directory=str(ROOT_DIR))
    server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    print(f"RaatNama FM listening at http://localhost:{port}")
    print(f"Live sync endpoint: http://localhost:{port}/api/videos")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
        server.server_close()


if __name__ == "__main__":
    main()
