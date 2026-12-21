"""Terminal dashboard (`patchwork-agent start`): the loop with a live view.

    ┌ Patchwork agent  GCRB…CAVJ · RTX 3060 (6 GB) · web console: live ───────┐
    │ Find › Enter › Train › Self-check › Submit › Score                       │
    │ 14:02:11 think  Matches rules: sarcasm, 0.5B fits VRAM …                │
    │ 14:02:12 chain  x402 entry fee paid: 0.5                                 │
    │ …                                                                         │
    │ epoch 2/2 ███████████░░░ 76%  loss 0.412  eta 9s   ▁▂▃▂▁▁ loss           │
    │ GPU 63% · VRAM 3.1/6.0 GB · est. cost $0.01 · bounty #8 · run r_1a2b    │
    └──────────────────────────────────────────────────────────────────────────┘

`DashboardModel` turns events into what is shown and has no UI code, so it is
tested on its own. The agent loop runs on a background thread and hands its
events to the app.
"""

from __future__ import annotations

import subprocess
import threading
import time
from dataclasses import dataclass, field

#: Finding includes downloading the public data: the agent decides before paying.
STAGES = ("Find", "Enter", "Train", "Self-check", "Submit", "Score")
TAG_STYLES = {
    "think": "cyan",
    "act": "blue",
    "train": "magenta",
    "eval": "yellow",
    "chain": "green",
    "error": "bold red",
    "status": "white",
}


@dataclass
class DashboardModel:
    stage: int = 0
    bounty: int | None = None
    run: str | None = None
    progress: float = 0.0
    epoch: str = ""
    loss: float | None = None
    eta_s: int | None = None
    losses: list[float] = field(default_factory=list)
    scores: dict[str, int] = field(default_factory=dict)
    train_seconds: float = 0.0
    _train_started: float | None = None

    def update(self, event: dict) -> None:
        kind = event.get("type")
        msg = event.get("msg") or ""
        if event.get("bounty") is not None:
            self.bounty = event["bounty"]
        if event.get("run"):
            if event["run"] != self.run:
                self._new_run(event["run"])
        if kind == "status" and msg.startswith("Bounty #"):
            self.stage = 0
        elif kind == "chain" and (msg.startswith("x402 entry fee paid") or msg.startswith("Entered bounty")):
            self.stage = 1
        elif kind == "train":
            self.stage = 2
            if self._train_started is None:
                self._train_started = time.monotonic()
            self.progress = float(event.get("progress", 0))
            self.epoch = f"epoch {event.get('epoch')}/{event.get('of')}"
            if event.get("loss") is not None:
                self.loss = float(event["loss"])
                self.losses = (self.losses + [self.loss])[-120:]
            self.eta_s = event.get("eta_s")
            if self.progress >= 1:
                self.train_seconds = time.monotonic() - self._train_started
        elif kind == "act" and msg.startswith("Self-check"):
            self.stage = 3
        elif kind == "eval" and event.get("set"):
            if event["set"] == "hidden":
                self.stage = 5
            self.scores[event["set"]] = int(event.get("score", 0))
        elif kind in ("act", "chain") and ("sealed" in msg.lower() or "Uploaded" in msg):
            self.stage = 4

    def _new_run(self, run: str) -> None:
        self.run = run
        self.progress = 0.0
        self.epoch = ""
        self.loss = None
        self.eta_s = None
        self.losses = []
        self.scores = {}
        self._train_started = None

    def pipeline(self) -> str:
        """Rich markup: done stages dim, the current one highlighted."""
        parts = []
        for i, name in enumerate(STAGES):
            if i < self.stage:
                parts.append(f"[green]{name}[/green]")
            elif i == self.stage:
                parts.append(f"[bold reverse] {name} [/bold reverse]")
            else:
                parts.append(f"[dim]{name}[/dim]")
        return " › ".join(parts)

    def train_line(self) -> str:
        if not self.epoch:
            return "[dim]no training yet[/dim]"
        bits = [self.epoch, f"{self.progress * 100:.0f}%"]
        if self.loss is not None:
            bits.append(f"loss {self.loss:.3f}")
        if self.eta_s is not None and self.progress < 1:
            bits.append(f"eta {self.eta_s}s")
        if self.scores:
            bits.append("  ".join(f"{k} {v / 100:.2f}%" for k, v in self.scores.items()))
        return "   ".join(bits)


def gpu_usage() -> tuple[int, float, float] | None:
    """(utilisation %, VRAM used GB, VRAM total GB) from nvidia-smi, if there is one."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        util, used, total = (float(x) for x in out.stdout.strip().splitlines()[0].split(","))
        return int(util), used / 1024, total / 1024
    except Exception:
        return None


def run_dashboard(agent, poll_seconds: float, live=None, gpu_cost_per_hour: float = 0.0) -> None:
    """Runs the agent loop on a background thread with the dashboard in front."""
    from rich.markup import escape
    from textual.app import App, ComposeResult
    from textual.containers import Horizontal, Vertical
    from textual.widgets import Footer, ProgressBar, RichLog, Sparkline, Static

    from .events import format_event

    model = DashboardModel()
    stop = threading.Event()
    gpu_label = agent.gpu.label if agent.gpu else "no GPU"
    address = f"{agent.address[:4]}…{agent.address[-4:]}"

    class AgentApp(App):
        TITLE = "Patchwork agent"
        CSS = """
        Screen { layout: vertical; }
        #top { height: 3; padding: 0 1; border-bottom: solid $panel; }
        #log { height: 1fr; padding: 0 1; }
        #train { height: 4; padding: 0 1; border-top: solid $panel; }
        #bar { width: 40; }
        #spark { width: 1fr; height: 2; }
        #trainline { height: 1; }
        #stats { height: 1; padding: 0 1; color: $text-muted; }
        """
        BINDINGS = [("q", "quit", "Quit"), ("c", "clear", "Clear log")]

        def compose(self) -> ComposeResult:
            with Vertical(id="top"):
                yield Static(id="title")
                yield Static(id="pipeline")
            yield RichLog(id="log", markup=True, wrap=True, highlight=False)
            with Vertical(id="train"):
                yield Static(id="trainline")
                with Horizontal():
                    yield ProgressBar(id="bar", total=100, show_eta=False)
                    yield Sparkline([], id="spark")
            yield Static(id="stats")
            yield Footer()

        def on_mount(self) -> None:
            agent.events.sinks.append(lambda e: self.call_from_thread(self.on_agent_event, e))
            self.refresh_view()
            self.set_interval(2.0, self.refresh_stats)
            threading.Thread(target=self.loop, daemon=True).start()

        def loop(self) -> None:
            try:
                agent.run(poll_seconds, stop=stop.is_set)
            except Exception as e:  # shown in the log; the app stays up
                self.call_from_thread(self.on_agent_event, {"t": time.strftime("%H:%M:%S"), "type": "error", "msg": f"loop stopped: {e}"})

        def on_agent_event(self, event: dict) -> None:
            model.update(event)
            style = TAG_STYLES.get(event["type"], "white")
            self.query_one("#log", RichLog).write(
                f"[dim]{event.get('t', '')}[/dim] [{style}]{event['type']:<6}[/{style}] {escape(format_event(event))}"
            )
            self.refresh_view()

        def refresh_view(self) -> None:
            web = live.state if live else "off"
            self.query_one("#title", Static).update(
                f"[b]Patchwork agent[/b]  {address} · {gpu_label} · web console: {escape(web)}"
            )
            self.query_one("#pipeline", Static).update(model.pipeline())
            self.query_one("#trainline", Static).update(model.train_line())
            self.query_one("#bar", ProgressBar).update(progress=model.progress * 100)
            spark = self.query_one("#spark", Sparkline)
            # One value or none draws as a solid block: show the curve once there is one.
            spark.display = len(model.losses) > 1
            if spark.display:
                spark.data = model.losses

        def refresh_stats(self) -> None:
            usage = gpu_usage()
            gpu = f"GPU {usage[0]}% · VRAM {usage[1]:.1f}/{usage[2]:.1f} GB" if usage else "GPU n/a"
            cost = model.train_seconds / 3600 * gpu_cost_per_hour
            where = f"bounty #{model.bounty}" if model.bounty else "waiting for bounties"
            run = f" · run {model.run}" if model.run else ""
            sent = f" · {live.sent} event{'' if live.sent == 1 else 's'} streamed" if live else ""
            self.query_one("#stats", Static).update(f"{gpu} · est. cost ${cost:.2f} · {where}{run}{sent}")
            self.refresh_view()

        def action_clear(self) -> None:
            self.query_one("#log", RichLog).clear()

        def on_unmount(self) -> None:
            stop.set()

    AgentApp().run()
