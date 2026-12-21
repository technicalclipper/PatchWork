"""Streams the agent's events to the web console (WS /live/<agent>/publish).

The API proves the stream is the agent's: it sends a one-time challenge and
the agent answers with a SEP-53 signature by its Stellar key. Events then go
one per message. Sending happens on a background thread with a bounded
queue: a slow or missing connection drops the oldest events, never stalls
training. It reconnects with backoff.
"""

from __future__ import annotations

import json
import queue
import threading
import time

from stellar_sdk import Keypair

from .submit import sign_message

#: Stay under the server's limit (20 events a second, bursts of 40).
MIN_INTERVAL = 1 / 15


class LiveSink:
    def __init__(self, url: str, keypair: Keypair, max_queue: int = 2000, connect=None):
        self.url = url
        self.keypair = keypair
        self.queue: queue.Queue = queue.Queue(max_queue)
        self.state = "connecting"
        self.viewers = 0
        self.sent = 0
        self.dropped = 0
        self._stop = threading.Event()
        self._connect = connect or _ws_connect
        self._thread = threading.Thread(target=self._run, name="live-sink", daemon=True)
        self._thread.start()

    def __call__(self, event: dict) -> None:
        try:
            self.queue.put_nowait(event)
        except queue.Full:
            try:
                self.queue.get_nowait()
                self.dropped += 1
            except queue.Empty:
                pass
            self.queue.put_nowait(event)

    def close(self, timeout: float = 5.0) -> None:
        """Sends what is queued (up to `timeout`), then stops."""
        deadline = time.monotonic() + timeout
        while not self.queue.empty() and self.state == "live" and time.monotonic() < deadline:
            time.sleep(0.05)
        self._stop.set()
        self._thread.join(timeout=2)

    # -- background ------------------------------------------------------------

    def _run(self) -> None:
        backoff = 1.0
        while not self._stop.is_set():
            try:
                with self._connect(self.url) as ws:
                    self._authenticate(ws)
                    self.state = "live"
                    backoff = 1.0
                    self._pump(ws)
            except Exception as e:  # network, auth or server close: retry later
                self.state = f"offline: {type(e).__name__}: {e}"[:200]
            if self._stop.wait(backoff):
                break
            backoff = min(backoff * 2, 30.0)
        self.state = "stopped"

    def _authenticate(self, ws) -> None:
        challenge = json.loads(ws.recv(timeout=10))
        if challenge.get("type") != "challenge" or "message" not in challenge:
            raise ConnectionError(f"expected a challenge, got {challenge.get('type')!r}")
        ws.send(json.dumps({"signature": sign_message(self.keypair, challenge["message"])}))
        ready = json.loads(ws.recv(timeout=10))
        if ready.get("type") != "ready":
            raise ConnectionError(f"not accepted: {ready}")
        self.viewers = int(ready.get("viewers", 0))

    def _pump(self, ws) -> None:
        last = 0.0
        while not self._stop.is_set():
            try:
                event = self.queue.get(timeout=0.5)
            except queue.Empty:
                continue
            wait = MIN_INTERVAL - (time.monotonic() - last)
            if wait > 0:
                time.sleep(wait)
            try:
                ws.send(json.dumps(event))
            except Exception:
                self(event)  # keep it for the next connection
                raise
            last = time.monotonic()
            self.sent += 1


def _ws_connect(url: str):
    from websockets.sync.client import connect

    return connect(url, open_timeout=10, close_timeout=2, max_size=2**20)


def publish_url(config: dict, address: str) -> str:
    return config["live"]["publish"].replace("{agent}", address)
