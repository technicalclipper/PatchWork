# Demo video tools

How the demo video was made: the pitch deck with a voiceover, then a real bounty recorded from the web app while it ran on testnet, sped up where marked. Everything runs locally: the voice is [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (open weights, on the CPU), the music is synthesized, and ffmpeg comes from the `imageio-ffmpeg` package.

| File | Does |
|---|---|
| `narration.json` | Every spoken line, with the voice and speed |
| `voice.py` | Turns the lines into WAV files (only the ones whose text changed) |
| `render_cards.py` | Screenshots each deck slide, renders the live-demo title card, the step labels and the speed badges |
| `record_live.py` | Follows the next bounty through the web app (board, bounty page, live console, score, settlement, Verify, profile, Stellar Expert) and saves screencast frames with timestamps and markers |
| `music.py` | An original, quiet music bed |
| `edit.py` | Cuts the video from the markers and the agent's events, fits each shot to its line, adds labels, badges and crossfades, ducks the music under the voice and normalises loudness |

## Making it again

Tools go in their own environment so the project's stays untouched:

```bash
uv venv .data/video/.venv --python 3.12
uv pip install --python .data/video/.venv/Scripts/python.exe --extra-index-url https://download.pytorch.org/whl/cpu \
  --index-strategy unsafe-best-match "torch==2.7.1" kokoro soundfile imageio-ffmpeg playwright truststore \
  "en_core_web_sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl"
```

Then, with the API (`npm run api`), the web app (`npm run web`), Microsoft Edge, and a GPU on mains power (on battery, training can slow enough to miss the deadline):

```bash
PY=.data/video/.venv/Scripts/python.exe
$PY demo/video/voice.py demo/video/narration.json .data/video/voice
$PY demo/video/record_live.py .data/video/live <agent address> &   # start first
DURATION=900 bash demo/scripts/testnet-agent-e2e.sh                 # the bounty it records
cp .data/agent-e2e/viewer.jsonl .data/video/live/events.jsonl
$PY demo/video/render_cards.py .data/video/stills <bounty id>
$PY demo/video/edit.py .data/video .data/video/patchwork-demo.mp4
```

Recording takes about 15 minutes and the edit about 17. If the run's numbers differ from the labels in `render_cards.py` or the lines in `narration.json` (87% self-check, 90.00%, −0.5 point), change them before rendering. The video itself is not in git; the published run is bounty #17 in [docs/TESTNET.md](../../docs/TESTNET.md#the-demo-video-run-bounty-17).
