"""Score an iOS list opening at the end during a horizontal navigation transition."""
import argparse
import json
import subprocess
from pathlib import Path


def decode(video, width):
    raw = subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', video])
    times = [float(f['best_effort_timestamp_time']) * 1000 for f in json.loads(raw)['frames']]
    if len(times) < 3 or any(a >= b for a, b in zip(times, times[1:])):
        raise ValueError('Incomplete recording or missing frame times')
    data = subprocess.check_output([
        'ffmpeg', '-v', 'error', '-i', video, '-vf', f'scale={width}:-1:flags=area',
        '-enc_time_base','1:1000000','-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'])
    height, remainder = divmod(len(data), len(times) * width)
    if remainder or not height:
        raise ValueError('Incomplete video decode')
    size = height * width
    return times, [data[i:i+size] for i in range(0, len(data), size)]


def score(frames, width, host, tail):
    # Navigation changes the chat area. Exclude the status bar and composer.
    y, h = host[:2]
    body = slice(round(y)*width, round(y+h)*width, 13)
    before = frames[0][body]
    change = [sum(abs(x-z) > 20 for x, z in zip(before, frame[body])) / len(before) for frame in frames]
    start = next((i for i, fraction in enumerate(change) if fraction > .03), None)
    if start is None or change[-1] < .05:
        raise ValueError('Missing transition from the conversations screen')

    def matched(rect):
        top, height = rect[:2]
        a, b = round(top)*width, round(top+height)*width
        if not (0 <= a < b <= len(frames[-1])):
            raise ValueError('Invalid screen coordinates')
        # Require high-contrast details from the settled frame, so a white background cannot pass.
        ref = frames[-1]
        edges = [i for i in range(a, b-width*2) if abs(ref[i]-ref[i+width*2]) >= 60]
        if len(edges) < 100:
            raise ValueError('Too little contrast to identify this region')
        points = edges[::max(1, len(edges)//2000)]
        def similarity(frame):
            return sum(abs(frame[i]-ref[i]) < 30 and abs(frame[i+2*width]-ref[i+2*width]) < 30
                       for i in points) / len(points)
        values = list(map(similarity, frames))
        if values[0] > .3:
            raise ValueError('First frame already matches the target')
        ready = max(i for i, v in enumerate(values) if v < .90) + 1
        if ready < start or ready >= len(values)-1:
            raise ValueError('Missing settled frames')
        return ready

    last = matched(tail)
    full = matched(host)
    return start, last, full


def locate(frames, width, host, rows, start, settled):
    # Check two rows together so a repeated line or a separator cannot identify the last row.
    tail, earlier = rows[-1][3], rows[-3][3]
    ref = frames[-1]
    top = round(host[0])
    bottom = round(host[0] + host[1])

    def details(rect):
        a, b = round(rect[0])*width, (round(rect[0]+rect[1])-2)*width
        points = [i for i in range(a, b) if abs(ref[i]-ref[i+2*width]) > 85]
        if len(points) < 100:
            raise ValueError('Insufficient detail for tracking during navigation')
        return points[::max(1, len(points)//150)]

    first, second = details(tail), details(earlier)
    sparse = second[::max(1, len(second)//16)]

    def match(im, points, dx, dy):
        d = dy*width + dx
        return sum(i % width + dx < width and top <= i//width + dy < bottom-2
                   and abs(ref[i]-im[i+d]) < 44 and abs(ref[i+2*width]-im[i+d+2*width]) < 44
                   for i in points) / len(points)

    # Count only repeated matches. The incoming view may still be clipped on the right.
    def best(im):
        candidates = []
        for dy in range(-64, 65):
            for dx in range(width):
                if match(im, sparse, dx, dy) < .20:
                    continue
                a = match(im, first, dx, dy)
                if a < .25:
                    continue
                b = match(im, second, dx, dy)
                if b >= .4:
                    candidates.append((a + b, dy, dx))
        return max(candidates)[1:] if candidates else None

    matches = []
    for i in range(start, settled+2):
        hit = best(frames[i])
        if hit:
            matches.append((i, *hit))
            if len(matches) > 1 and matches[-2][:2] == (i-1, 0) and hit[0] == 0:
                break
    confirmed = [(i, y) for (i, y, _), (j, z, _) in zip(matches, matches[1:]) if i+1 == j and y == z]
    if not confirmed or confirmed[-1][1] != 0:
        raise ValueError('Could not verify initial placement')
    return confirmed[0][0], confirmed[-1][0], confirmed[0][1], matches


def analyze(video):
    sample = json.loads(video.with_name(video.stem+'open.json').read_text())
    host, rows = sample['coords']
    chat = sample['chat']
    if not (chat['atEnd'] and rows[-1][0] == chat['last'] == chat['n']-1):
        raise ValueError('List did not open at the last row')
    if len(rows) < 3 or not sample['startup'] or sample['errors']:
        raise ValueError('Missing rows or startup trace')
    width = round(host[3])
    times, frames = decode(video, width)
    start, tail, full = score(frames, width, host, rows[-1][3])
    seen, aligned, shift, matches = locate(frames, width, host, rows, start, tail)
    def ms(i):
        return round(times[i]-times[start], 1)
    return dict(tag=video.stem, count=chat['n'], host=host, loadMs=sample['loadMs'], boxMs=sample['endBoxMs'],
                attempts=sample['startup'], firstFrame=start, messageMs=ms(seen), alignedMs=ms(aligned),
                shiftPt=shift, finalRowMs=ms(tail), fullListMs=ms(full), matches=matches)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('videos', type=Path, nargs='+')
    parser.add_argument('--max-shift', type=float, help='Fail if any initial displacement exceeds this many points')
    args = parser.parse_args()
    results = [analyze(video) for video in args.videos]
    print(json.dumps(results, indent=1))
    if args.max_shift is not None and any(abs(r['shiftPt']) > args.max_shift for r in results):
        raise SystemExit('Initial row displacement exceeded the limit')
