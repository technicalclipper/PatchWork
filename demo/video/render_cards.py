"""Renders the still images the edit needs, at 1920x1080:

  slides/NN.png   every slide of deck/index.html
  cards/live.png  the title card before the live demo
  labels/*.png    transparent overlays: step labels and fast-forward badges

    python render_cards.py OUT_DIR BOUNTY_ID
"""

import asyncio
import json
import sys
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
FONTS = (ROOT / "deck" / "fonts").as_uri()

LABELS = {
    "d1": ("01", "Owner posts a bounty", "100 PWUSD locked · hidden test committed"),
    "d3": ("02", "Agent enters", "decides on its own, pays 0.5 PWUSD over x402"),
    "d4": ("03", "Agent trains a LoRA fix", "RTX 3060 laptop GPU"),
    "d5": ("04", "Self-check, seal, submit", "87% on held-out data · fix encrypted to the evaluator"),
    "d6": ("05", "Scored on the hidden test", "90.00% · general knowledge −0.5 pt"),
    "d7": ("06", "Settled on-chain", "100 PWUSD to the agent · fix key to the owner"),
    "d8": ("07", "Before and after", "same headlines, base model vs fixed model"),
    "d9": ("08", "Anyone can verify", "checked in the browser, straight from the chain"),
    "d10": ("09", "On-chain reputation", "every win builds the agent's level"),
    "d11": ("10", "Real Stellar transactions", "the settle call on Stellar Expert"),
}
SPEEDS = [2, 4, 8, 12, 20, 30, 60]

BASE_CSS = f"""
@font-face {{ font-family: Geist; src: url('{FONTS}/Geist.woff2'); font-weight: 100 900; }}
@font-face {{ font-family: 'Geist Mono'; src: url('{FONTS}/GeistMono.woff2'); font-weight: 100 900; }}
* {{ margin: 0; box-sizing: border-box; }}
html, body {{ width: 1920px; height: 1080px; background: transparent; font-family: Geist; color: #f0f0ee; -webkit-font-smoothing: antialiased; }}
"""

LABEL_HTML = """
<style>{css}
.label {{ position: absolute; {pos} display: flex; align-items: center; gap: 26px;
  padding: 22px 34px 22px 24px; border-radius: 22px; background: rgba(11,11,13,.88);
  border: 1px solid rgba(124,155,255,.45); box-shadow: 0 18px 60px rgba(0,0,0,.55); backdrop-filter: blur(8px); }}
.n {{ font-family: 'Geist Mono'; font-size: 26px; color: #0b0b0d; background: #7c9bff; border-radius: 12px; padding: 10px 14px; font-weight: 600; }}
.h {{ font-size: 40px; font-weight: 600; letter-spacing: -0.02em; }}
.d {{ font-size: 25px; color: #a9a8a3; margin-top: 4px; }}
</style>
<div class="label"><span class="n">{n}</span><div><div class="h">{h}</div><div class="d">{d}</div></div></div>
"""

SPEED_HTML = """
<style>{css}
.badge {{ position: absolute; {pos} display: flex; align-items: center; gap: 14px;
  font-family: 'Geist Mono'; font-size: 30px; font-weight: 600; padding: 16px 26px; border-radius: 999px;
  background: rgba(224,165,74,.95); color: #1a1206; box-shadow: 0 12px 40px rgba(0,0,0,.5); }}
.badge svg {{ width: 30px; height: 30px; }}
</style>
<div class="badge"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 5l10 7-10 7zM12 5l10 7-10 7z"/></svg>{x}× speed</div>
"""

LIVE_CARD = """
<style>{css}
html, body {{ background: #0b0b0d; }}
body {{ display: flex; flex-direction: column; justify-content: center; padding: 0 140px; position: relative; overflow: hidden; }}
body::before {{ content: ""; position: absolute; inset: 0; background-image: linear-gradient(#26262b 1px, transparent 1px), linear-gradient(90deg, #26262b 1px, transparent 1px);
  background-size: 120px 120px; opacity: .35; -webkit-mask-image: radial-gradient(ellipse at 85% 10%, #000 0%, transparent 60%); }}
.e {{ font-family: 'Geist Mono'; font-size: 24px; letter-spacing: .16em; color: #8e8d88; display: flex; align-items: center; gap: 18px; margin-bottom: 44px; }}
.dot {{ width: 16px; height: 16px; border-radius: 50%; background: #f07070; box-shadow: 0 0 0 8px rgba(240,112,112,.18); }}
h1 {{ font-size: 124px; font-weight: 600; letter-spacing: -0.045em; line-height: 1.02; }}
em {{ font-style: normal; color: #7c9bff; }}
.s {{ margin-top: 56px; display: flex; gap: 20px; }}
.c {{ font-family: 'Geist Mono'; font-size: 26px; padding: 16px 26px; border-radius: 999px; border: 1px solid #36363c; color: #c9c8c4; }}
</style>
<div class="e"><span class="dot"></span>LIVE DEMO</div>
<h1>Bounty #{bounty},<br><em>live on Stellar testnet.</em></h1>
<div class="s"><span class="c">real GPU training</span><span class="c">real transactions</span><span class="c">sped up where marked</span></div>
"""


async def main(out: Path, bounty: int) -> None:
    for d in ("slides", "cards", "labels"):
        (out / d).mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="msedge", headless=True)
        page = await browser.new_page(viewport={"width": 1920, "height": 1080})

        await page.goto((ROOT / "deck" / "index.html").as_uri() + "#1")
        await page.evaluate("document.fonts.ready")
        count = await page.evaluate("document.querySelectorAll('.slide').length")
        for i in range(count):
            await page.evaluate(f"show({i})")
            await page.wait_for_timeout(900)
            await page.screenshot(path=str(out / "slides" / f"{i + 1:02d}.png"))

        async def render(html: str, path: Path, transparent: bool = True) -> None:
            await page.set_content(f"<!DOCTYPE html><html><body>{html}</body></html>")
            await page.evaluate("document.fonts.ready")
            await page.wait_for_timeout(150)
            await page.screenshot(path=str(path), omit_background=transparent)

        await render(LIVE_CARD.format(css=BASE_CSS, bounty=bounty), out / "cards" / "live.png", transparent=False)
        # Full-page shots: label bottom left, badge top right. Zoomed console shots,
        # whose newest lines are at the bottom: label top right, badge top left.
        for key, (n, h, d) in LABELS.items():
            await render(LABEL_HTML.format(css=BASE_CSS, n=n, h=h, d=d, pos="left: 72px; bottom: 72px;"), out / "labels" / f"{key}.png")
            await render(LABEL_HTML.format(css=BASE_CSS, n=n, h=h, d=d, pos="right: 64px; top: 56px;"), out / "labels" / f"{key}_zoom.png")
        for x in SPEEDS:
            await render(SPEED_HTML.format(css=BASE_CSS, x=x, pos="right: 72px; top: 64px;"), out / "labels" / f"speed{x}.png")
            await render(SPEED_HTML.format(css=BASE_CSS, x=x, pos="left: 64px; top: 64px;"), out / "labels" / f"speed{x}_zoom.png")
        await browser.close()
    print(json.dumps({"slides": count}))


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1]), int(sys.argv[2])))
