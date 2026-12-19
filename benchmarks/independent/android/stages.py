#!/usr/bin/env python3
"""Place uncovered-list frames of a native-window recording in their arm, mode and step.

usage: stages.py VIDEO.mp4 [--check WINDOWCHECK.txt] [--scale N] [--min-band PX] [--frames]

scripts/experimental/native-window/index.js runs CASES in order. Each trial remounts with the status
label "Mount" (fling), then shows "Measuring" (scrollToIndex, growth, raw jumps). This reads the label
from each frame, so every stage boundary comes from the recording itself:
  - the label's dark-pixel width relative to the list host decides Mount or Measuring;
  - frames without the host are blank (before the first trial, or the final results screen);
  - each Measuring run's length must match its trial's raw-jump count, which differs by arm and mode.
Any structural doubt (unknown label, wrong stage count, blank or unknown frames between stages,
Measuring length that fits another trial, recording cut before the results screen) exits 2 and
scores nothing. Launch frames before the first label are startup, never scored. Magenta bands from present.py are then placed in a stage and step:
  initial  Mount frames before the first fully covered frame (new list's legitimate empty state)
  fling    later Mount frames
  measure  Measuring frames
Bands in fling or measure exit 1. Initial bands are reported but do not fail.
--check cross-checks the arm/mode order against WindowCheck log lines (e.g. coverage/check.txt).
Needs ffmpeg and ffprobe on PATH; no Python packages.
"""
import json, re, subprocess, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from present import bands, magenta_rows, probe  # noqa: E402

# Order and pacing copied from scripts/experimental/native-window/index.js.
CASES = [("sync", "quiet"), ("rewrite", "quiet"), ("rewrite", "observer"),
         ("sync", "observer"), ("sync", "fallback"), ("rewrite", "fallback")]
MOUNT_MIN_S = 2.8                 # fling wait(2800); the 600 ms lead can overlap cold-start paint
MEASURE_BASE_S = 0.5 + 0.7        # landing wait(500) + growth wait(700)
JUMP_S = 1.2                      # each raw jump polls for 1200 ms


def raw_jumps(arm, mode):
    return 4 if arm == "rewrite" and mode != "fallback" else 3


# Label width / host width. Measured on the 1080x2400 historical recording: Mount 0.121-0.124,
# Measuring 0.200, nothing else in either band.
MOUNT_RATIO = (0.08, 0.16)
MEASURE_RATIO = (0.17, 0.27)
LABEL_ROWS = 0.04                 # label band above the host, as a fraction of frame height
MIN_RUN = 3                       # shorter label runs count as flicker


def _mask(lo, hi):
    return bytes(1 if lo <= v <= hi else 0 for v in range(256))


CEF_R, CEF_G, CEF_B = _mask(170, 232), _mask(200, 250), _mask(235, 255)  # row background #cef
MAG_R, MAG_G = _mask(200, 255), _mask(0, 90)                                   # host background magenta
DARK = _mask(0, 110)


def _bits(line, table, channel):
    return int.from_bytes(line[channel::3].translate(table), "big")


def host_rows(buf, w, h):
    """Per row: count of list-host pixels (light blue row background or magenta)."""
    out = []
    for y in range(h):
        line = buf[y * w * 3:(y + 1) * w * 3]
        b = _bits(line, CEF_B, 2)
        cef = _bits(line, CEF_R, 0) & _bits(line, CEF_G, 1) & b
        magenta = _bits(line, MAG_R, 0) & _bits(line, MAG_G, 1) & _bits(line, MAG_R, 2)
        host = cef | magenta
        out.append(host.bit_count())
    return out


def label(buf, w, h):
    """Return (state, ratio): blank, mount, measure or unknown."""
    hosts = host_rows(buf, w, h)
    top = next((y for y, n in enumerate(hosts) if n >= w // 2), None)
    if top is None:
        return "blank", None
    width = max(hosts[top:top + 8])
    lo, right = w, -1
    for y in range(max(0, top - int(h * LABEL_ROWS)), top):
        line = buf[y * w * 3:(y + 1) * w * 3]
        dark = _bits(line, DARK, 0) & _bits(line, DARK, 1) & _bits(line, DARK, 2)
        if dark:
            # One byte per pixel, pixel 0 most significant.
            lo = min(lo, w - 1 - (dark.bit_length() - 1) // 8)
            right = max(right, w - 1 - ((dark & -dark).bit_length() - 1) // 8)
    if right < 0 or width <= 0:
        return "unknown", None
    ratio = (right - lo + 1) / width
    if MOUNT_RATIO[0] <= ratio <= MOUNT_RATIO[1]:
        return "mount", ratio
    if MEASURE_RATIO[0] <= ratio <= MEASURE_RATIO[1]:
        return "measure", ratio
    return "unknown", ratio


def read_frames(video, scale):
    """Yield (pts, state, ratio, band_px, top_px, magenta_px) per decoded frame."""
    w, h, pts = probe(video)
    sw, sh = w // scale, h // scale
    size = sw * sh * 3
    with subprocess.Popen(["ffmpeg", "-v", "error", "-i", video, "-fps_mode", "passthrough", "-vf", f"scale={sw}:{sh}:flags=neighbor",
                             "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        i = 0
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            state, ratio = label(buf, sw, sh)
            rows = magenta_rows(buf, sw, sh)
            band, start = bands(rows, max(2, sw // 40))
            yield (pts[i] if i < len(pts) else None, state, ratio, band * scale, (start or 0) * scale, sum(rows) * scale * scale)
            i += 1
        if proc.wait():
            raise RuntimeError(f"ffmpeg failed on {video}")
    if i != len(pts):
        raise RuntimeError(f"decoded {i} frames but ffprobe listed {len(pts)}; frame times would be misaligned")


def runs(states):
    """Collapse per-frame states to [state, first, last] runs."""
    out = []
    for i, s in enumerate(states):
        if out and out[-1][0] == s:
            out[-1][2] = i
        else:
            out.append([s, i, i])
    return out


def segment(frames, cases=CASES):
    """Split frames into stages. Returns (stages, problems); any problem means the video is unscorable."""
    problems = []
    if not frames:
        return [], ["no frames decoded"]
    if any(f[0] is None for f in frames):
        problems.append("frame timestamps missing")
        return [], problems
    rs = runs([f[1] for f in frames])
    # Launch frames (no host, or host before its label draws) precede the first trial.
    while rs and rs[0][0] in ("blank", "unknown"):
        rs.pop(0)
    # A short run between two runs of the same label is flicker inside that run.
    merged = []
    for r in rs:
        if merged and r[0] == merged[-1][0]:
            merged[-1][2] = r[2]
        elif r[2] - r[1] + 1 < MIN_RUN and r[0] != "blank":
            problems.append(f"{r[0]} flicker frames {r[1]}-{r[2]} at {frames[r[1]][0]:.3f}s")
            merged.append(r)
        else:
            merged.append(r)
    rs = merged
    body = rs[:]
    tail = body.pop() if body and body[-1][0] == "blank" else None
    if tail is None:
        problems.append("recording ends before the results screen; last stage may be cut")
    for r in body:
        if r[0] in ("blank", "unknown"):
            problems.append(f"{r[0]} frames {r[1]}-{r[2]} ({frames[r[1]][0]:.3f}-{frames[r[2]][0]:.3f}s) inside the run")
    labelled = [r for r in body if r[0] in ("mount", "measure")]
    pairs = []
    i = 0
    while i < len(labelled):
        if labelled[i][0] == "mount" and i + 1 < len(labelled) and labelled[i + 1][0] == "measure":
            pairs.append((labelled[i], labelled[i + 1]))
            i += 2
        else:
            problems.append(f"unpaired {labelled[i][0]} at {frames[labelled[i][1]][0]:.3f}s")
            i += 1
    if len(pairs) != len(cases):
        problems.append(f"found {len(pairs)} Mount/Measuring stages, expected {len(cases)}")
    stages = []
    for n, ((mount, measure), (arm, mode)) in enumerate(zip(pairs, cases), 1):
        start = frames[mount[1]][0]
        measure_start = frames[measure[1]][0]
        # The next stage's first frame (or the results screen) ends this stage's Measuring step.
        nxt = measure[2] + 1
        end = frames[nxt][0] if nxt < len(frames) else frames[measure[2]][0]
        jumps = raw_jumps(arm, mode)
        fitted = round((end - measure_start - MEASURE_BASE_S) / JUMP_S)
        stage = dict(stage=n, arm=arm, mode=mode, mount=[round(start, 3), round(measure_start, 3)],
                     measuring=[round(measure_start, 3), round(end, 3)], jumps=jumps, fittedJumps=fitted,
                     frames=[mount[1], measure[2]])
        if measure_start - start < MOUNT_MIN_S - 0.1:
            problems.append(f"stage {n} {arm} {mode}: Mount lasted {measure_start - start:.2f}s, fixture needs {MOUNT_MIN_S:.1f}s")
        if fitted != jumps:
            problems.append(f"stage {n} {arm} {mode}: Measuring lasted {end - measure_start:.2f}s, fits {fitted} raw jumps, expected {jumps}")
        stages.append(stage)
    return stages, problems


def score(frames, stages, min_band=6):
    """Attach magenta frames to stages and steps. Returns (failures, initial)."""
    failures, initial = [], []
    for s in stages:
        first, last = s["frames"]
        covered = False
        s["bad"] = []
        for i in range(first, last + 1):
            pts, state, _, band, top, magenta = frames[i]
            if band < min_band:
                if state == "mount":
                    covered = True
                continue
            step = "measure" if state == "measure" else "fling" if covered else "initial"
            since = pts - (s["measuring"][0] if step == "measure" else s["mount"][0])
            entry = dict(frame=i, t=round(pts, 3), step=step, since=round(since, 3), band_px=band, top_px=top, magenta_px=magenta)
            s["bad"].append(entry)
            (initial if step == "initial" else failures).append(dict(entry, stage=s["stage"], arm=s["arm"], mode=s["mode"]))
    return failures, initial


def window_checks(path):
    out = []
    for line in Path(path).read_text().splitlines():
        m = re.search(r"WindowCheck (\{.*\})", line)
        if m:
            d = json.loads(m.group(1))
            out.append((d.get("arm"), d.get("mode")))
    return out


def analyze(video, check=None, scale=3, min_band=6):
    frames = list(read_frames(video, scale))
    stages, problems = segment(frames)
    if check:
        logged = window_checks(check)
        if logged != CASES:
            problems.append(f"WindowCheck order {logged} differs from fixture order")
    inside = {i for s in stages for i in range(s["frames"][0], s["frames"][1] + 1)}
    unscored = [i for i, f in enumerate(frames) if f[3] >= min_band and i not in inside]
    failures, initial = score(frames, stages, min_band) if not problems else ([], [])
    return dict(video=video, frames=len(frames), scorable=not problems, problems=problems, stages=stages,
                failures=failures, initial=initial, outsideStages=len(unscored))


def main(argv):
    args, check, scale, min_band, dump = [], None, 3, 6, False
    it = iter(argv)
    for a in it:
        if a == "--check":
            check = next(it)
        elif a == "--scale":
            scale = int(next(it))
        elif a == "--min-band":
            min_band = int(next(it))
        elif a == "--frames":
            dump = True
        else:
            args.append(a)
    if len(args) != 1:
        sys.exit(__doc__)
    if dump:
        for i, f in enumerate(read_frames(args[0], scale)):
            print(i, f"{f[0]:.3f}", f[1], None if f[2] is None else round(f[2], 3), f[3])
        return 0
    result = analyze(args[0], check, scale, min_band)
    print(json.dumps(result, indent=1))
    if not result["scorable"]:
        return 2
    return 1 if result["failures"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
