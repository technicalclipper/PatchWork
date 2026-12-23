"""Synthesizes the narration with Kokoro (open weights, runs locally on the CPU).

    python voice.py narration.json OUT_DIR

Writes OUT_DIR/<id>.wav (24 kHz mono) for each line whose text changed since
the last run, and OUT_DIR/durations.json with every line's length in seconds.
"""

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

try:
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

from kokoro import KPipeline


def main(script: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    spec = json.loads(script.read_text(encoding="utf-8"))
    done_file = out / "done.json"
    done = json.loads(done_file.read_text()) if done_file.exists() else {}
    pipeline = None
    durations = {}
    for line in spec["lines"]:
        key = hashlib.sha256(f"{spec['voice']}|{spec['speed']}|{line['text']}".encode()).hexdigest()
        wav = out / f"{line['id']}.wav"
        if done.get(line["id"]) != key or not wav.exists():
            pipeline = pipeline or KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M")
            audio = np.concatenate([a.numpy() for _, _, a in pipeline(line["text"], voice=spec["voice"], speed=spec["speed"])])
            sf.write(wav, audio, 24000)
            done[line["id"]] = key
            print(f"{line['id']}: {len(audio) / 24000:.2f}s", flush=True)
        durations[line["id"]] = sf.info(wav).duration
    done_file.write_text(json.dumps(done, indent=1))
    (out / "durations.json").write_text(json.dumps(durations, indent=1))
    print(f"total {sum(durations.values()):.1f}s")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
