"""Records the web app while a real bounty runs on testnet.

Follows the next bounty from the moment it appears on the board, through the
agent's live console, the score, settlement and the reveal, to the Verify page
and the agent's profile. Frames come from the browser's screencast (JPEG at
1920x1080) with their own timestamps; markers.json records when each shot and
each on-chain event happened, so the editor can cut and speed up by time.

    python record_live.py OUT_DIR AGENT_ADDRESS

Start it before demo/scripts/testnet-agent-e2e.sh. Needs the API (8787) and
the web app (3000) running, and Microsoft Edge.
"""

import asyncio
import base64
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

WEB = "http://localhost:3000"
API = "http://localhost:8787"


def api(path: str):
    try:
        with urllib.request.urlopen(API + path, timeout=10) as r:
            return json.load(r)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return None


def next_bounty_id() -> int:
    n = 1
    while api(f"/bounties/{n}") is not None:
        n += 1
    return n


async def main(out: Path, agent: str) -> None:
    frames = out / "frames"
    frames.mkdir(parents=True, exist_ok=True)
    index = open(out / "frames.txt", "w", encoding="utf-8")
    markers: list[dict] = []

    def mark(name: str, **extra) -> None:
        markers.append({"name": name, "t": time.time(), **extra})
        (out / "markers.json").write_text(json.dumps(markers, indent=1))
        print(f"[{time.strftime('%H:%M:%S')}] {name} {extra or ''}", flush=True)

    bid = next_bounty_id()
    mark("start", bounty=bid)

    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="msedge", headless=True)
        ctx = await browser.new_context(viewport={"width": 1440, "height": 810}, device_scale_factor=4 / 3, color_scheme="dark")
        await ctx.add_init_script(
            f"localStorage.setItem('patchwork.theme','dark');localStorage.setItem('patchwork.agent','{agent}');"
            "addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');"
            "s.textContent='nextjs-portal{display:none!important}';document.head.appendChild(s);});"
        )
        page = await ctx.new_page()
        cdp = await ctx.new_cdp_session(page)
        count = 0

        def on_frame(params: dict) -> None:
            nonlocal count
            name = f"{count:06d}.jpg"
            (frames / name).write_bytes(base64.b64decode(params["data"]))
            index.write(f"{params['metadata']['timestamp']:.4f} {name}\n")
            count += 1
            asyncio.ensure_future(cdp.send("Page.screencastFrameAck", {"sessionId": params["sessionId"]}))

        cdp.on("Page.screencastFrame", on_frame)
        await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": 1920, "maxHeight": 1080})

        async def go(path: str, name: str, settle: float = 2.5) -> None:
            await page.goto(WEB + path, wait_until="networkidle")
            await page.wait_for_timeout(int(settle * 1000))
            mark(name)

        async def glide(to: int | str, ms: int = 2500) -> None:
            """Smooth scroll to a y position, or to the top of the first element matching a selector."""
            await page.evaluate(
                """([to, ms]) => new Promise(done => {
                    const el = typeof to === 'string' ? document.querySelector(to) : null;
                    const y0 = scrollY;
                    const y1 = el ? el.getBoundingClientRect().top + scrollY - 96 : to;
                    const t0 = performance.now();
                    const ease = t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2;
                    const step = now => {
                        const k = Math.min((now - t0) / ms, 1);
                        scrollTo(0, y0 + (y1 - y0) * ease(k));
                        k < 1 ? requestAnimationFrame(step) : done();
                    };
                    requestAnimationFrame(step);
                })""",
                [to, ms],
            )

        async def until(check, every: float = 3.0, limit: float = 1800.0):
            t0 = time.time()
            while time.time() - t0 < limit:
                value = check()
                if value:
                    return value
                await page.wait_for_timeout(int(every * 1000))
            raise TimeoutError("waited too long")

        def bounty():
            return api(f"/bounties/{bid}") or {}

        # 1. The board, until the owner's new bounty shows up.
        await go("/", "board")
        await until(lambda: bounty().get("id"))
        await page.wait_for_timeout(1500)
        await page.reload(wait_until="networkidle")
        await page.wait_for_timeout(2500)
        mark("board_new")
        await page.wait_for_timeout(3000)

        # 2. The bounty page.
        await go(f"/bounties/{bid}", "bounty_open")
        await page.wait_for_timeout(2000)
        await glide(700, 3500)
        await page.wait_for_timeout(2500)
        await glide(0, 2000)
        await page.wait_for_timeout(1000)

        # 3. The agent's live console, until the evaluator has posted a score.
        await go("/agent/live", "live", settle=1.5)
        # The console's newest lines sit at the bottom of the page: keep it pinned there.
        await page.evaluate("setInterval(() => scrollTo(0, document.documentElement.scrollHeight), 400)")
        await until(lambda: bounty().get("submissionCount", 0) >= 1)
        mark("submitted")
        await until(lambda: bounty().get("scoredCount", 0) >= 1)
        mark("scored")
        await page.wait_for_timeout(6000)

        # 4. The score on the bounty page, then settlement.
        await go(f"/bounties/{bid}", "bounty_scored")
        await page.wait_for_timeout(5000)
        await until(lambda: bounty().get("status") == "settled", every=5)
        mark("settled")
        await page.reload(wait_until="networkidle")
        await page.wait_for_timeout(2500)
        mark("bounty_settled")
        await page.wait_for_timeout(3000)
        height = await page.evaluate("document.documentElement.scrollHeight - innerHeight")
        await glide(height, 12000)
        await page.wait_for_timeout(3000)
        await glide(0, 2500)

        # 5. The reveal and the Verify page.
        await until(lambda: (bounty().get("reveal") or {}).get("salt"), every=5)
        mark("revealed")
        await go(f"/verify/{bid}", "verify", settle=1.0)
        await page.wait_for_timeout(9000)
        height = await page.evaluate("document.documentElement.scrollHeight - innerHeight")
        await glide(height, 8000)
        await page.wait_for_timeout(4000)

        # 6. The agent's public profile and the trainer's dashboard.
        await go(f"/agents/{agent}", "profile")
        await page.wait_for_timeout(5000)
        await go("/agent", "dashboard")
        await page.wait_for_timeout(6000)

        # 7. The settlement transaction on Stellar Expert.
        settle = next((e["txHash"] for e in bounty().get("events", []) if e["type"] == "settled"), None)
        if settle:
            await page.goto(f"https://stellar.expert/explorer/testnet/tx/{settle}", wait_until="networkidle")
            await page.wait_for_timeout(5000)
            mark("explorer", tx=settle)
            await page.wait_for_timeout(5000)
            await glide(500, 4000)
            await page.wait_for_timeout(3000)

        mark("end")
        await cdp.send("Page.stopScreencast")
        await browser.close()
    index.close()
    (out / "bounty.json").write_text(json.dumps(bounty(), indent=1))


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1]), sys.argv[2]))
