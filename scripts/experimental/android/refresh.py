"""Score pull-to-refresh callbacks and the spinner disc relative to the list top."""
import subprocess
import sys
from pathlib import Path


def position(path):
    data = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1", "-f", "image2pipe", "-c:v", "ppm", "-"
    ])
    magic, size, depth, rgb = data.split(b"\n", 3)
    width, height = map(int, size.split())
    assert (magic, depth, len(rgb)) == (b"P6", b"255", 3 * width * height)
    center = width // 2
    stripe = []
    for y in range(height):
        i = (y * width + center) * 3
        r, g, b = rgb[i:i+3]
        if r < 30 and min(g, b) > 220:
            stripe.append(y)
    if not stripe:
        raise ValueError("missing cyan reference stripe")
    top = stripe[-1] + 1
    scale = rgb[(top-1)*width*3:top*width*3].count(b"\x00\xff\xff") / 320
    if scale < 0.9 or abs(len(stripe) / scale - 5) > 1:
        raise ValueError("unexpected marker size")
    disc = []
    for y in range(top, top + int(190 * scale)):
        row = (y * width + center) * 3
        band = rgb[row - int(20*scale)*3:row + int(20*scale)*3]
        if sum(min(pixel) > 220 for pixel in zip(*[iter(band)] * 3)) > 12 * scale:
            disc.append((y - top) / scale)
    if not disc:
        raise ValueError("missing refresh spinner")
    return disc[0], disc[-1]


def score(folder):
    ok = True
    for i in range(8):
        api = "custom" if i & 1 else "default"
        pad = "content" if i & 2 else "style"
        label = f"{'sync' if i < 4 else 'rewrite'} {pad} {api}"
        try:
            callback = f'"Case {i} refresh 1"' in (folder / f"{i}.snap").read_text()
            first, last = position(folder / f"{i}.png")
            middle = (first + last) / 2
            passed = callback and abs(middle - 124) <= 3 and 30 <= last - first <= 42
            print(label, f"{first:.1f}..{last:.1f} dp, single callback {callback}", "PASS" if passed else "FAIL")
            ok &= passed
        except (OSError, ValueError, subprocess.CalledProcessError) as error:
            ok = False
            print(label, "FAIL", error)
    return ok


if __name__ == "__main__":
    sys.exit(not score(Path(sys.argv[1])))
