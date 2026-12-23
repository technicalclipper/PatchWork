"""Synthesizes an original, quiet music bed (no samples, no downloads).

A warm pad over a I-V-vi-IV progression in C, a soft sub bass, a gentle
plucked arpeggio with an echo, and a light pulse. 48 kHz stereo.

    python music.py SECONDS OUT.wav
"""

import sys

import numpy as np
import soundfile as sf

SR = 48000
BPM = 96
CHORD_BEATS = 8  # two bars per chord
PROGRESSION = [  # MIDI notes: C, G, Am, F
    [48, 55, 60, 64, 67],
    [43, 55, 59, 62, 67],
    [45, 57, 60, 64, 69],
    [41, 53, 57, 60, 65],
]


def hz(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


def lowpass(x: np.ndarray, cutoff: float) -> np.ndarray:
    spec = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    spec *= 1 / np.sqrt(1 + (f / cutoff) ** 4)
    return np.fft.irfft(spec, len(x))


def saw(f: float, t: np.ndarray, phase: float) -> np.ndarray:
    return 2 * ((f * t + phase) % 1.0) - 1


def main(seconds: float, out: str) -> None:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    beat = 60 / BPM
    chord_len = CHORD_BEATS * beat
    rng = np.random.default_rng(7)
    pad_l = np.zeros(n)
    pad_r = np.zeros(n)
    bass = np.zeros(n)
    pluck = np.zeros(n)
    pulse = np.zeros(n)

    k = 0
    start = 0.0
    while start < seconds:
        chord = PROGRESSION[k % len(PROGRESSION)]
        a, b = int(start * SR), min(int((start + chord_len + 2.5) * SR), n)
        seg = t[a:b] - start
        env = np.clip(seg / 1.8, 0, 1) * np.clip((chord_len + 2.5 - seg) / 2.5, 0, 1)
        for note in chord[1:]:
            for detune, pan in ((-0.07, 0.25), (0.0, 0.5), (0.07, 0.75)):
                v = saw(hz(note + detune), seg, rng.random()) * env * 0.05
                pad_l[a:b] += v * (1 - pan)
                pad_r[a:b] += v * pan
        bass[a:b] += np.sin(2 * np.pi * hz(chord[0] - 12) * seg) * env * 0.22
        # Arpeggio: eighth notes over the chord tones, up and down.
        tones = chord[1:] + [chord[2] + 12] + chord[3:1:-1]
        for i in range(CHORD_BEATS * 2):
            s = start + i * beat / 2
            if s >= seconds:
                break
            note = tones[i % len(tones)] + 12
            p0, p1 = int(s * SR), min(int((s + 1.2) * SR), n)
            st = t[p0:p1] - s
            tone = np.sin(2 * np.pi * hz(note) * st) + 0.25 * np.sin(2 * np.pi * hz(note) * 2 * st)
            pluck[p0:p1] += tone * np.exp(-st * 5.5) * np.clip(st / 0.004, 0, 1) * 0.06
        for i in range(CHORD_BEATS):
            s = start + i * beat
            p0, p1 = int(s * SR), min(int((s + 0.35) * SR), n)
            st = t[p0:p1] - s
            sweep = 2 * np.pi * (45 * st + (110 - 45) * (1 - np.exp(-st * 30)) / 30)
            pulse[p0:p1] += np.sin(sweep) * np.exp(-st * 11) * (0.16 if i % 2 == 0 else 0.07)
        k += 1
        start += chord_len

    pad_l, pad_r = lowpass(pad_l, 1400), lowpass(pad_r, 1400)
    lfo = 1 + 0.12 * np.sin(2 * np.pi * t / 9)
    pad_l *= lfo
    pad_r *= lfo
    d = int(beat * 0.75 * SR)  # dotted-eighth echo
    echo = np.zeros(n)
    echo[d:] = pluck[:-d] * 0.35
    echo[2 * d:] += pluck[: -2 * d] * 0.15
    pluck_l = lowpass(pluck + np.roll(echo, 0), 5000)
    pluck_r = lowpass(pluck * 0.8 + echo * 1.3, 5000)
    left = pad_l + bass + pluck_l + pulse
    right = pad_r + bass + pluck_r + pulse

    fade_in, fade_out = int(2 * SR), int(5 * SR)
    ramp = np.ones(n)
    ramp[:fade_in] = np.linspace(0, 1, fade_in)
    ramp[-fade_out:] = np.linspace(1, 0, fade_out)
    mix = np.stack([left, right], axis=1) * ramp[:, None]
    mix /= np.abs(mix).max() / 0.7
    sf.write(out, mix.astype(np.float32), SR)


if __name__ == "__main__":
    main(float(sys.argv[1]), sys.argv[2])
