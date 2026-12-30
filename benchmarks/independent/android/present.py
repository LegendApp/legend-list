#!/usr/bin/env python3
"""Find uncovered list area in recorded frames.

usage: present.py VIDEO.mp4 [VIDEO.mp4 ...] [--scale N] [--min-band PX]
The fixture paints magenta (#ff00ff) behind every list, so magenta pixels in a frame are list area with
no row drawn. Each encoded frame is decoded once (Android screenrecord encodes a frame when the screen
changes). Reports per video: decoded frames, frames with an uncovered band of at least --min-band
physical pixels (default 6) and the worst band, with each bad frame's timestamp.
Needs ffmpeg and ffprobe on PATH; no Python packages.
"""
import json, subprocess, sys

R = bytes(1 if v >= 200 else 0 for v in range(256))
G = bytes(1 if v <= 90 else 0 for v in range(256))


def probe(video):
    s = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", video], capture_output=True, text=True, check=True).stdout)["streams"][0]
    pts = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0", video], capture_output=True, text=True, check=True).stdout.split()
    return s["width"], s["height"], [float(p.strip(",")) for p in pts if p.strip(",") not in ("", "N/A")]


def magenta_rows(buf, w, h):
    """Count magenta pixels per row of an rgb24 frame."""
    rows = []
    stride = w * 3
    for y in range(h):
        line = buf[y * stride:(y + 1) * stride]
        r = int.from_bytes(line[0::3].translate(R), "big")
        g = int.from_bytes(line[1::3].translate(G), "big")
        b = int.from_bytes(line[2::3].translate(R), "big")
        rows.append((r & g & b).bit_count())
    return rows


def bands(rows, min_pixels):
    """Longest run of rows that each contain at least min_pixels magenta pixels, and its start row."""
    best, start, run, run_start = 0, None, 0, 0
    for y, n in enumerate(rows):
        if n >= min_pixels:
            if run == 0:
                run_start = y
            run += 1
            if run > best:
                best, start = run, run_start
        else:
            run = 0
    return best, start


def analyze(video, scale=3, min_band=6):
    w, h, pts = probe(video)
    sw, sh = w // scale, h // scale
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", video, "-fps_mode", "passthrough", "-vf", f"scale={sw}:{sh}:flags=neighbor", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    size = sw * sh * 3
    frames = len(raw) // size
    bad, worst = [], 0
    for i in range(frames):
        rows = magenta_rows(raw[i * size:(i + 1) * size], sw, sh)
        band, start = bands(rows, max(2, sw // 40))
        band_px = band * scale
        if band_px >= min_band:
            bad.append({"frame": i, "t": round(pts[i], 3) if i < len(pts) else None, "band_px": band_px, "top_px": start * scale, "magenta_px": sum(rows) * scale * scale})
        worst = max(worst, band_px)
    return {"video": video, "size": [w, h], "frames": frames, "bad_frames": len(bad), "worst_band_px": worst, "bad": bad[:40]}


if __name__ == "__main__":
    args, scale, min_band = [], 3, 6
    it = iter(sys.argv[1:])
    for a in it:
        if a == "--scale":
            scale = int(next(it))
        elif a == "--min-band":
            min_band = int(next(it))
        else:
            args.append(a)
    if not args:
        sys.exit(__doc__)
    failed = False
    for v in args:
        summary = analyze(v, scale, min_band)
        print(json.dumps(summary))
        failed |= not summary["frames"] or summary["bad_frames"] > 0
    sys.exit(int(failed))
