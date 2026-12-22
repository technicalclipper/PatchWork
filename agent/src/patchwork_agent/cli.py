"""patchwork-agent command line.

  patchwork-agent start                       the loop with the terminal dashboard
  patchwork-agent run [--once] [--bounty N [--wait]]
                                              the loop: find, enter, train, self-check, submit
  patchwork-agent plan                        what it would do with each open bounty (pays nothing)
  patchwork-agent enter N                     pay a bounty's entry fee over x402 (or enter a free one)
  patchwork-agent status                      what it has done so far
  patchwork-agent train --spec FILE           train and self-check offline from local files

Settings come from the environment (or .env): API_URL, AGENT_SECRET (an S...
key or a Stellar CLI identity name), AGENT_RULES (rules YAML), AGENT_WORK_DIR,
AGENT_STRATEGIES, AGENT_DEVICE. Network, contract and token come from the
API's /config.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path

from .events import ConsoleSink, Events, JsonlSink, new_run_id
from .job import JobFiles, run_job
from .strategy import load_strategies, load_strategy

DEFAULT_STRATEGY = Path("strategies/label-lora-sft.yaml")


@dataclass
class Settings:
    api_url: str
    secret: str | None
    rules: str | None
    work_dir: Path
    strategies: Path
    device: str | None

    @classmethod
    def from_env(cls) -> "Settings":
        env = os.environ.get
        return cls(
            api_url=env("API_URL", "http://localhost:8787"),
            secret=env("AGENT_SECRET"),
            rules=env("AGENT_RULES") or None,
            work_dir=Path(env("AGENT_WORK_DIR", ".data/agent")),
            strategies=Path(env("AGENT_STRATEGIES", "strategies")),
            device=env("AGENT_DEVICE") or None,
        )


def build_agent(
    settings: Settings,
    rules_path: str | None = None,
    console: bool = True,
    live: bool = True,
    submit: bool = True,
):
    """Wires the loop to the API, the chain and this machine.

    Returns (agent, live sink or None).
    """
    from stellar_sdk import SorobanServer

    from .api import Api
    from .chain import AgentChain, ContractError, resolve_keypair
    from .hardware import detect_gpu
    from .loop import Agent, EntryRefused, Paid
    from .rules import TOKEN_UNITS, Rules, tokens
    from .live import LiveSink, publish_url
    from .state import State
    from .submit import seal_and_submit
    from .x402 import PaymentError, enter_bounty

    if not settings.secret:
        raise SystemExit("AGENT_SECRET is not set (an S... key or a Stellar CLI identity such as pw-agent)")
    api = Api(settings.api_url)
    config = api.config()
    keypair = resolve_keypair(settings.secret)
    server = SorobanServer(config["rpcUrl"])
    chain = AgentChain(config["rpcUrl"], config["networkPassphrase"], config["contractId"], keypair)
    rules = Rules.load(rules_path or settings.rules)
    work = settings.work_dir

    def pay(bounty: dict) -> Paid:
        if int(bounty["entryFee"]) == 0:
            try:
                return Paid(fee=0.0, entry_tx=chain.enter(bounty["id"]))
            except ContractError as e:
                raise EntryRefused(str(e)) from e
        if not config["x402"]["enabled"]:
            raise EntryRefused("the API does not take paid entries (x402 is off)")
        try:
            entry = enter_bounty(
                api.base,
                bounty["id"],
                keypair,
                server,
                config["networkPassphrase"],
                max_amount=int(rules.max_entry_fee * TOKEN_UNITS),
                asset=config["x402"]["asset"],
            )
        except PaymentError as e:
            raise EntryRefused(str(e)) from e
        return Paid(fee=tokens(entry.amount), entry_tx=entry.entry_tx, payment_tx=entry.payment_tx)

    def ask(question: str) -> bool:
        if not sys.stdin.isatty():
            return False
        return input(f"{question} [y/N] ").strip().lower() in ("y", "yes")

    def submit_fix(bounty_id: int, adapter: Path, run_dir: Path, ev: Events):
        if not config.get("evaluatorSealKey"):
            raise RuntimeError("the API publishes no evaluator seal key to seal fixes to")
        return seal_and_submit(adapter, bounty_id, config["evaluatorSealKey"], api, chain, keypair, ev, run_dir)

    sinks = [JsonlSink(work / "events.jsonl")]
    if console:
        sinks.insert(0, ConsoleSink())
    live_sink = LiveSink(publish_url(config, keypair.public_key), keypair) if live else None
    if live_sink:
        sinks.append(live_sink)
    events = Events(sinks)
    agent = Agent(
        api,
        keypair.public_key,
        load_strategies(settings.strategies),
        rules,
        State(work / "state.json"),
        events,
        work,
        detect_gpu(),
        pay=pay,
        level=chain.agent_level,
        ask=ask,
        device=settings.device,
        submit=submit_fix if submit else None,
    )
    return agent, live_sink


def cmd_run(args, settings: Settings) -> int:
    agent, live = build_agent(settings, args.rules, live=not args.no_live, submit=not args.no_submit)
    gpu = agent.gpu.label if agent.gpu else "no GPU"
    agent.events.status(
        f"Agent {agent.address} on {gpu}. Strategies: {', '.join(s.name for s in agent.strategies) or 'none'}",
        gpu=agent.gpu.name if agent.gpu else None,
        vram_gb=round(agent.gpu.vram_gb, 1) if agent.gpu else None,
        strategies=", ".join(s.name for s in agent.strategies),
    )
    try:
        if args.bounty:
            record = agent.take(args.bounty)
            if args.wait:
                record = agent.wait_for_result(args.bounty)
            print(json.dumps(record, indent=2))
            ok = ("ready", "skipped", "submitted", "scored", "won", "lost")
            return 0 if record.get("status") in ok else 1
        if args.once:
            agent.tick()
            return 0
        agent.run(args.poll)
    except KeyboardInterrupt:
        agent.events.status("Stopped")
    finally:
        if live:
            live.close()
    return 0


def cmd_start(args, settings: Settings) -> int:
    from .dashboard import run_dashboard

    agent, live = build_agent(settings, args.rules, console=False, live=not args.no_live)
    try:
        run_dashboard(agent, args.poll, live=live, gpu_cost_per_hour=agent.rules.gpu_cost_per_hour)
    finally:
        if live:
            live.close()
    return 0


def cmd_plan(args, settings: Settings) -> int:
    agent, _ = build_agent(settings, args.rules, live=False)
    bounties = agent.api.bounties("open")
    if not bounties:
        agent.events.status("No open bounties")
    for b in bounties:
        a = agent.assess(b["id"], agent.events)
        agent.events.think(a.decision.message(str((a.spec or {}).get("task", "?")), a.params_b), bounty=b["id"])
    return 0


def cmd_enter(args, settings: Settings) -> int:
    agent, _ = build_agent(settings, args.rules, live=False)
    bounty = agent.api.bounty(args.bounty)
    paid = agent.pay(bounty)
    print(json.dumps({"bounty": args.bounty, "fee": paid.fee, "paymentTx": paid.payment_tx, "entryTx": paid.entry_tx}, indent=2))
    return 0


def cmd_status(args, settings: Settings) -> int:
    from .state import State

    state = State(settings.work_dir / "state.json")
    print(json.dumps(state.data, indent=2))
    return 0


def cmd_train(args, settings: Settings) -> int:
    spec_path = Path(args.spec)
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    root = Path(args.data_root)
    data = spec.get("data", {})
    files = JobFiles(
        train_pool=root / data["train_pool"],
        public_examples=root / data["public_examples"] if data.get("public_examples") else None,
        regression=root / data["regression"] if data.get("regression") else None,
    )
    run = new_run_id()
    out = Path(args.out) if args.out else settings.work_dir / "runs" / run
    events = Events([ConsoleSink(), JsonlSink(out / "events.jsonl")], run)
    result = run_job(
        spec,
        files,
        load_strategy(args.strategy),
        out,
        events,
        target_bps=args.target,
        device=args.device or settings.device,
    )
    print(json.dumps({"run": run, "adapter": str(result.adapter_dir), "report": str(result.report), **result.check.to_dict()}, indent=2))
    return 0 if result.check.passes else 1


def main(argv: list[str] | None = None) -> int:
    from dotenv import load_dotenv

    load_dotenv()
    # Trust the OS certificate store, like a browser: TLS-inspecting proxies and
    # antivirus put their root there, not in Python's bundled list.
    import truststore

    truststore.inject_into_ssl()
    # The event stream is the progress display; keep library chatter out of it.
    for name, value in (
        ("HF_HUB_DISABLE_PROGRESS_BARS", "1"),
        ("HF_HUB_DISABLE_SYMLINKS_WARNING", "1"),
        ("HF_HUB_VERBOSITY", "error"),
        ("TRANSFORMERS_VERBOSITY", "error"),
    ):
        os.environ.setdefault(name, value)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    p = argparse.ArgumentParser(prog="patchwork-agent", description="Patchwork agent runner")
    sub = p.add_subparsers(dest="command", required=True)

    r = sub.add_parser("run", help="the loop: find bounties, enter, train and self-check")
    r.add_argument("--once", action="store_true", help="look at the open bounties once and exit")
    r.add_argument("--bounty", type=int, help="take this one bounty and exit")
    r.add_argument("--poll", type=float, default=30, help="seconds between polls")
    r.add_argument("--wait", action="store_true", help="with --bounty: follow the fix until it is won or lost")
    r.add_argument("--no-submit", action="store_true", help="stop at a self-checked fix; do not seal or submit")
    r.add_argument("--no-live", action="store_true", help="do not stream events to the web console")
    r.add_argument("--rules", help="rules YAML (default: AGENT_RULES, else built-in defaults)")
    r.set_defaults(fn=cmd_run)

    st = sub.add_parser("start", help="the loop with the terminal dashboard")
    st.add_argument("--poll", type=float, default=30)
    st.add_argument("--no-live", action="store_true")
    st.add_argument("--rules")
    st.set_defaults(fn=cmd_start)

    pl = sub.add_parser("plan", help="show what the agent would do with each open bounty; pays nothing")
    pl.add_argument("--rules")
    pl.set_defaults(fn=cmd_plan)

    e = sub.add_parser("enter", help="pay a bounty's entry fee over x402, or enter a free bounty")
    e.add_argument("bounty", type=int)
    e.add_argument("--rules")
    e.set_defaults(fn=cmd_enter)

    s = sub.add_parser("status", help="print what the agent has done")
    s.set_defaults(fn=cmd_status)

    t = sub.add_parser("train", help="train and self-check a fix offline from local files")
    t.add_argument("--spec", required=True)
    t.add_argument("--strategy", default=str(DEFAULT_STRATEGY))
    t.add_argument("--data-root", default=".", help="spec data paths are relative to this folder")
    t.add_argument("--out")
    t.add_argument("--target", type=int, help="override the spec's target (basis points)")
    t.add_argument("--device")
    t.set_defaults(fn=cmd_train)

    args = p.parse_args(argv)
    return args.fn(args, Settings.from_env())


if __name__ == "__main__":
    sys.exit(main())
