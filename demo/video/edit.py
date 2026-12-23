"""Cuts the demo video from the recorded pieces.

    python edit.py VIDEO_DIR OUT.mp4

VIDEO_DIR holds what the other scripts made: live/ (record_live.py),
voice/ (voice.py), stills/ (render_cards.py). The pacing follows the voice:
each shot lasts as long as its line plus a breath, and the live footage is
trimmed and sped up (always with an on-screen speed badge) to fit.
"""

import json
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg

FF = imageio_ffmpeg.get_ffmpeg_exe()
HERE = Path(__file__).resolve().parent
FPS = 30
XF = 0.45  # crossfade between shots
LEAD = 0.5  # silence before a line
TAIL = 0.65  # and after it
FULL = "scale=1920:1080:flags=lanczos,unsharp=5:5:0.4"
ZOOM = "crop=1152:648:262:140,scale=1920:1080:flags=lanczos,unsharp=5:5:0.55"
ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-r", str(FPS)]

# The shots, in order.
DECK = [("still", f"slides/{i:02d}.png", f"s{i:02d}") for i in range(1, 15)]
SPEEDS = (2, 4, 8, 12, 20, 30, 60)


def fit(a: float, b: float, target: float) -> tuple[float, float, int]:
    """A sped-up stretch from a to b, at the badge speed that lands closest to target seconds."""
    speed = min(SPEEDS, key=lambda s: abs((b - a) / s - target))
    return (a, b, speed)


def plan_live(video: Path) -> list[dict]:
    """The live shots, cut from the recorder's markers and the agent's own events."""
    raw = json.loads((video / "live" / "markers.json").read_text())
    m = {x["name"]: x["t"] for x in raw}
    bounty = raw[0]["bounty"]
    t0 = m["start"]
    at = {k: v - t0 for k, v in m.items()}
    events = [json.loads(line) for line in (video / "live" / "events.jsonl").read_text(encoding="utf-8").splitlines()]

    def event(text: str) -> float:
        return next(e["at"] / 1000 - t0 for e in events if text in e["data"].get("msg", ""))

    train = event("LoRA r=")
    saved = event("Adapter saved")
    passed = event("Self-check passed")
    submitted = event("Fix sealed and submitted")
    scored = event("scored")
    first = fit(submitted + 1.5, scored - 2, 4)
    # The agent's first moves: live on screen if the console was open before it started.
    start = max(at["live"] + 1.2, event(f"Bounty #{bounty}:") - 0.3)
    x402 = event("x402 entry fee paid")
    if x402 - start > 8:
        enters = [(start, start + 4.7, 1), fit(start + 4.7, x402 + 0.9, 4), (x402 + 0.9, min(x402 + 4.9, train - 0.6), 1)]
    else:
        enters = [(start, min(start + 9.5, train - 0.6), 1)]
    return [
        dict(subs=[(at["board_new"] - 0.5, at["board_new"] + 6.5, 1)], view=FULL, voice="d1", label="d1"),
        dict(subs=[(at["bounty_open"] + 1.4, at["bounty_open"] + 9.4, 1)], view=FULL, voice="d2", label="d1"),
        dict(subs=enters, view=ZOOM, voice="d3", label="d3"),
        dict(subs=[(train - 0.6, train + 8.4, 1), fit(train + 8.4, saved + 0.3, 6)], view=ZOOM, voice="d4", label="d4"),
        dict(subs=[fit(saved + 0.3, passed, 6), (passed, submitted + 1.5, 2)], view=ZOOM, voice="d5", label="d5"),
        dict(subs=[first, (scored - 2, scored + 6.5, 1)], view=ZOOM, voice="d6", label="d6",
             voice_at=(first[1] - first[0]) / first[2] + 1.2),
        dict(subs=[(at["bounty_scored"] + 1.1, min(at["settled"] - 3, at["bounty_scored"] + 17.1), 2),
                   (at["bounty_settled"] + 0.2, at["bounty_settled"] + 2.9, 1)], view=FULL, voice="d7", label="d7"),
        dict(subs=[(at["bounty_settled"] + 2.9, at["bounty_settled"] + 13.9, 1)], view=FULL, voice="d8", label="d8"),
        dict(subs=[(at["verify"] + 0.6, at["verify"] + 22.6, 2)], view=FULL, voice="d9", label="d9"),
        dict(subs=[(at["profile"] + 0.8, at["profile"] + 5.8, 1)], view=FULL, voice="d10", label="d10"),
        dict(subs=[(at["explorer"] + 0.8, min(at["end"], at["explorer"] + 5.9), 1)], view=FULL, voice="d11", label="d11"),
    ]


OUTRO = [("still", "slides/15.png", "s15"), ("still", "slides/16.png", "s16")]


def ff(*args: str) -> None:
    subprocess.run([FF, "-y", "-loglevel", "error", *args], check=True)


def build_source(video: Path) -> Path:
    """One constant-frame-rate video of the whole recording, time 0 = recorder start."""
    out = video / "live_src.mp4"
    if out.exists():
        return out
    t0 = json.loads((video / "live" / "markers.json").read_text())[0]["t"]
    rows = [line.split() for line in (video / "live" / "frames.txt").read_text().splitlines()]
    lines = ["ffconcat version 1.0"]
    prev = 0.0
    for i, (ts, name) in enumerate(rows):
        start = 0.0 if i == 0 else float(ts) - t0
        nxt = float(rows[i + 1][0]) - t0 if i + 1 < len(rows) else start + 10
        lines += [f"file 'frames/{name}'", f"duration {max(nxt - start, 0.001):.4f}"]
        prev = nxt
    lines.append(f"file 'frames/{rows[-1][1]}'")
    listing = video / "live" / "frames.ffconcat"
    listing.write_text("\n".join(lines) + "\n")
    ff("-f", "concat", "-safe", "0", "-i", str(listing), "-vf", f"fps={FPS}", "-c:v", "libx264", "-preset", "veryfast",
       "-crf", "12", "-pix_fmt", "yuv420p", str(out))
    return out


def render_still(video: Path, img: str, dur: float, out: Path) -> None:
    frames = int(round(dur * FPS))
    zoom = f"zoompan=z='1+0.04*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1920x1080:fps={FPS}"
    ff("-loop", "1", "-framerate", str(FPS), "-t", f"{dur:.3f}", "-i", str(video / "stills" / img),
       "-vf", f"scale=3840:2160:flags=lanczos,{zoom},format=yuv420p", "-frames:v", str(frames), *ENC, str(out))


def render_live(video: Path, src: Path, shot: dict, dur: float, out: Path) -> None:
    seek = shot["subs"][0][0]
    inputs = ["-ss", f"{seek:.3f}", "-i", str(src)]
    parts, t, badges = [], 0.0, []
    suffix = "_zoom" if shot["view"] == ZOOM else ""
    for i, (a, b, speed) in enumerate(shot["subs"]):
        parts.append(f"[0:v]trim=start={a - seek:.3f}:end={b - seek:.3f},setpts=(PTS-STARTPTS)/{speed},fps={FPS},{shot['view']},setsar=1[p{i}]")
        length = (b - a) / speed
        if speed > 1:
            badges.append((f"speed{speed}{suffix}", t, t + length))
        t += length
    graph = parts + [f"{''.join(f'[p{i}]' for i in range(len(parts)))}concat=n={len(parts)}:v=1:a=0[v0]"]
    last, n = "v0", 1
    overlays = ([(shot["label"] + suffix, 0.35, dur)] if shot.get("label") else []) + badges
    for name, start, end in overlays:
        inputs += ["-loop", "1", "-framerate", str(FPS), "-t", f"{dur:.3f}", "-i", str(video / "stills" / "labels" / f"{name}.png")]
        fade = f"fade=in:st={start:.2f}:d=0.35:alpha=1"
        if end < dur - 0.1:
            fade += f",fade=out:st={end - 0.3:.2f}:d=0.3:alpha=1"
        graph.append(f"[{n}:v]format=rgba,{fade}[o{n}]")
        graph.append(f"[{last}][o{n}]overlay=0:0:shortest=0[v{n}]")
        last, n = f"v{n}", n + 1
    graph.append(f"[{last}]tpad=stop_mode=clone:stop_duration=30,trim=duration={dur:.3f},format=yuv420p[out]")
    ff(*inputs, "-filter_complex", ";".join(graph), "-map", "[out]", *ENC, str(out))


def main(video: Path, final: Path) -> None:
    durations = json.loads((video / "voice" / "durations.json").read_text())
    src = build_source(video)
    clips = video / "clips"
    clips.mkdir(exist_ok=True)

    timeline = []  # (clip path, duration, voice id, voice offset)
    shots = [*DECK, ("still", "cards/live.png", "t01"), *plan_live(video), *OUTRO]
    for k, shot in enumerate(shots):
        out = clips / f"{k:02d}.mp4"
        key_file = out.with_suffix(".key")
        key = json.dumps([shot, durations.get(shot[2] if isinstance(shot, tuple) else shot["voice"])], default=str)
        cached = out.exists() and key_file.exists() and key_file.read_text() == key
        if isinstance(shot, tuple):
            _, img, voice = shot
            dur = LEAD + durations[voice] + TAIL + (2.8 if voice == "s16" else 0)
            if not cached:
                render_still(video, img, dur, out)
            timeline.append((out, dur, voice, LEAD))
        else:
            at = shot.get("voice_at", LEAD)
            length = sum((b - a) / s for a, b, s in shot["subs"])
            dur = max(length, at + durations[shot["voice"]] + TAIL)
            if not cached:
                render_live(video, src, shot, dur, out)
            timeline.append((out, dur, shot["voice"], at))
        key_file.write_text(key)
        print(f"{out.name} {dur:5.1f}s {shot[2] if isinstance(shot, tuple) else shot['voice']}", flush=True)

    # Video: crossfade every shot into the next, fade in from and out to black.
    inputs, graph, starts = [], [], []
    total = 0.0
    for k, (clip, dur, _, _) in enumerate(timeline):
        inputs += ["-i", str(clip)]
        starts.append(0.0 if k == 0 else total - XF)
        if k == 0:
            total = dur
            continue
        prev = "0:v" if k == 1 else f"x{k - 1}"
        graph.append(f"[{prev}][{k}:v]xfade=transition=fade:duration={XF}:offset={total - XF:.3f}[x{k}]")
        total += dur - XF
    graph.append(f"[x{len(timeline) - 1}]fade=in:st=0:d=0.8,fade=out:st={total - 1.2:.3f}:d=1.2,format=yuv420p[v]")
    silent = video / "video_only.mp4"
    ff(*inputs, "-filter_complex", ";".join(graph), "-map", "[v]", *ENC, str(silent))

    # Audio: each line at its shot's start, the music ducked under the voice.
    music = video / "music.wav"
    subprocess.run([sys.executable, str(HERE / "music.py"), f"{total + 0.5:.2f}", str(music)], check=True)
    a_inputs, a_graph = [], []
    for k, (_, _, voice, at) in enumerate(timeline):
        a_inputs += ["-i", str(video / "voice" / f"{voice}.wav")]
        delay = int(round((starts[k] + at) * 1000))
        a_graph.append(f"[{k}:a]aresample=48000,adelay={delay}|{delay},pan=stereo|c0=c0|c1=c0[a{k}]")
    n = len(timeline)
    a_graph.append(f"{''.join(f'[a{k}]' for k in range(n))}amix=inputs={n}:normalize=0:duration=longest,"
                   f"highpass=f=70,acompressor=threshold=0.12:ratio=3:attack=5:release=90,apad=whole_dur={total:.3f},asplit=2[voice][key]")
    a_inputs += ["-i", str(music)]
    a_graph.append(f"[{n}:a]volume=0.22[mus]")
    a_graph.append("[mus][key]sidechaincompress=threshold=0.015:ratio=8:attack=30:release=500:makeup=1[duck]")
    a_graph.append(f"[voice][duck]amix=inputs=2:normalize=0:duration=first,atrim=duration={total:.3f},loudnorm=I=-15:TP=-1.5:LRA=11[aout]")
    audio = video / "audio.wav"
    ff(*a_inputs, "-filter_complex", ";".join(a_graph), "-map", "[aout]", "-ar", "48000", str(audio))

    ff("-i", str(silent), "-i", str(audio), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
       "-movflags", "+faststart", "-shortest", str(final))
    print(f"done: {final} ({total:.1f}s)")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
