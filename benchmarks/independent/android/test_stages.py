"""Run with python3 -B benchmarks/independent/android/test_stages.py.

Use STAGES_VIDEO=path/to/window.mp4 and STAGES_CHECK=check.txt to also validate a recording.
Set STAGES_HISTORICAL=1 for the original six-trial regression.
"""
import os
import unittest

from stages import CASES, JUMP_S, MEASURE_BASE_S, analyze, label, raw_jumps, score, segment

W, H = 120, 240
WHITE, CEF, MAGENTA, BLACK = (253, 253, 253), (201, 236, 251), (255, 0, 255), (0, 0, 0)


def frame(text_ratio=None, host=True, magenta_rows=0):
    """rgb24 frame: white screen, host box (x<100, rows 40..200) with an optional dark label above it."""
    px = [[WHITE] * W for _ in range(H)]
    if host:
        for y in range(40, 200):
            for x in range(100):
                px[y][x] = MAGENTA if y >= 200 - magenta_rows else CEF
        if text_ratio:
            for y in range(32, 38):
                for x in range(round(text_ratio * 100)):
                    px[y][x] = BLACK
    return bytes(c for row in px for p in row for c in p)


class Label(unittest.TestCase):
    def test_states(self):
        self.assertEqual(label(frame(0.12), W, H)[0], "mount")
        self.assertEqual(label(frame(0.20), W, H)[0], "measure")
        self.assertEqual(label(frame(0.12, magenta_rows=150), W, H)[0], "mount")  # an empty list keeps its label
        self.assertEqual(label(frame(None, host=False), W, H)[0], "blank")
        self.assertEqual(label(frame(None), W, H)[0], "unknown")    # host painted before its label
        self.assertEqual(label(frame(0.5), W, H)[0], "unknown")     # any other text never guesses a step
        self.assertEqual(label(frame(0.04), W, H)[0], "unknown")    # narrower than Mount


def trial(t, arm, mode, mount=3.4, step=0.05, bad=None):
    """Synthetic frames for one trial: (pts, state, ratio, band, top, magenta). bad maps offset -> band."""
    measure = MEASURE_BASE_S + JUMP_S * raw_jumps(arm, mode) + 0.05
    out = []
    for i in range(round((mount + measure) / step)):
        k = round(i * step, 2)
        state = "mount" if k < mount else "measure"
        band = (bad or {}).get(k, 0)
        out.append((round(t + k, 3), state, 0.12 if state == "mount" else 0.2, band, 0, band * 100))
    return out, t + mount + measure


def run(cases=CASES, startup=True, tail=True, edit=None, **bad):
    frames, t = [], 0.0
    if startup:
        frames += [(0.0, "blank", None, 0, 0, 0), (0.5, "unknown", None, 0, 0, 0)]
        t = 1.0
    for n, (arm, mode) in enumerate(cases, 1):
        part, t = trial(t, arm, mode, bad=bad.get(f"s{n}"))
        if edit:
            part = edit(n, part)
        frames += part
    if tail:
        frames.append((t, "blank", None, 0, 0, 0))
    return frames


class Segment(unittest.TestCase):
    def test_complete_run(self):
        stages, problems = segment(run())
        self.assertEqual(problems, [])
        self.assertEqual([(s["arm"], s["mode"], s["fittedJumps"]) for s in stages],
                         [(a, m, raw_jumps(a, m)) for a, m in CASES])

    def test_missing_stage(self):
        self.assertIn("found 5 Mount/Measuring stages, expected 6", segment(run(cases=CASES[:5]))[1])

    def test_swapped_order_is_caught_by_jump_count(self):
        swapped = [CASES[1], CASES[0], *CASES[2:]]
        problems = segment(run(cases=swapped))[1]
        self.assertTrue(any("stage 1 sync quiet" in p and "fits 4 raw jumps" in p for p in problems), problems)

    def test_gap_between_stages(self):
        def drop(n, part):
            return part + [(part[-1][0] + 0.01, "blank", None, 0, 0, 0)] * 3 if n == 3 else part
        problems = segment(run(edit=drop))[1]
        self.assertTrue(any(p.startswith("blank frames") and "inside the run" in p for p in problems), problems)

    def test_unknown_label_mid_stage(self):
        def smudge(n, part):
            if n == 2:
                part[10:15] = [(f[0], "unknown", 0.5, 0, 0, 0) for f in part[10:15]]
            return part
        self.assertTrue(any(p.startswith("unknown frames") for p in segment(run(edit=smudge))[1]))

    def test_label_flicker(self):
        def flick(n, part):
            if n == 4:
                part[20] = (part[20][0], "measure", 0.2, 0, 0, 0)
            return part
        self.assertTrue(any("flicker" in p for p in segment(run(edit=flick))[1]))

    def test_cut_recording(self):
        self.assertIn("recording ends before the results screen; last stage may be cut", segment(run(tail=False))[1])

    def test_short_mount(self):
        def shorten(n, part):
            return [f for f in part if f[1] == "measure" or f[0] >= part[0][0] + 1.0] if n == 2 else part
        self.assertTrue(any("stage 2 rewrite quiet: Mount lasted" in p for p in segment(run(edit=shorten))[1]))

    def test_no_frames(self):
        self.assertEqual(segment([]), ([], ["no frames decoded"]))


class Score(unittest.TestCase):
    def test_steps(self):
        # Stage 2: empty first frame (initial), a fling band after rows drew, a band on the first Measuring frame.
        frames = run(s2={0.0: 1575, 1.0: 138, 3.4: 1575}, s6={3.0: 6})
        stages, problems = segment(frames)
        self.assertEqual(problems, [])
        failures, initial = score(frames, stages)
        self.assertEqual([(f["stage"], f["mode"], f["step"], f["band_px"]) for f in failures],
                         [(2, "quiet", "fling", 138), (2, "quiet", "measure", 1575), (6, "fallback", "fling", 6)])
        self.assertEqual([(f["stage"], f["step"]) for f in initial], [(2, "initial")])

    def test_below_threshold_is_clean(self):
        frames = run(s3={1.0: 3})
        stages, _ = segment(frames)
        self.assertEqual(score(frames, stages), ([], []))


class Historical(unittest.TestCase):
    def test_recording(self):
        video = os.environ.get("STAGES_VIDEO")
        if not video:
            self.skipTest("set STAGES_VIDEO to check a recording")
        result = analyze(video, os.environ.get("STAGES_CHECK"))
        self.assertEqual(result["problems"], [])
        self.assertEqual(result["outsideStages"], 0)
        if os.environ.get("STAGES_HISTORICAL") == "1":
            self.assertEqual([(f["arm"], f["mode"], f["step"], f["band_px"]) for f in result["failures"]], [
                ("rewrite", "quiet", "measure", 1575), ("rewrite", "observer", "measure", 1575),
                ("rewrite", "fallback", "fling", 138), ("rewrite", "fallback", "fling", 6)])
            self.assertEqual(result["initial"], [])
        else:
            self.assertEqual(result["failures"], [])


if __name__ == "__main__":
    unittest.main()
