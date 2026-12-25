"""Score the bound snapshots of List QA and ListCoverage. No UI automation."""
import json
import re
import sys
from pathlib import Path


def records(text):
    for line in text.splitlines():
        if '{"arm":' not in line:
            continue
        yield json.JSONDecoder().raw_decode(line[line.index('{"arm":'):])[0]


MOVE_MS = 34


def landing(trace, origin, target):
    """Score a non-animated jump from [ms, native scroll offset, row top] samples.

    Rows are placed in content coordinates, so a visible top must equal target - scroll.
    The scroll handler and measureInWindow may disagree by one sample, so a top may match
    a neighboring sample's offset. Until the offset moves the row is off screen and that
    time is counted separately as movement latency.
    """
    if not trace or abs(trace[-1][1] - target) > 1:
        return ['never reached the target offset']
    failures = []
    moved = next(i for i, (_, scroll, _) in enumerate(trace) if abs(scroll - target) <= 1)
    for i, (ms, scroll, top) in enumerate(trace):
        if abs(scroll - (target if i >= moved else origin)) > 1:
            failures.append(f'offset {scroll} at {ms} ms')
        elif top is None:
            if i >= moved:
                failures.append(f'blank row at {ms} ms')
        elif not any(abs(top - (target - s)) <= 1 for _, s, _ in trace[max(0, i - 1):i + 2]):
            failures.append(f'row at {top} with offset {scroll} at {ms} ms')
    if trace[moved][0] > MOVE_MS:
        failures.append(f'moved after {trace[moved][0]} ms')
    return failures


def overlap_failures(result):
    """The destination must appear without inheriting an in-flight layout transition."""
    if not result or result['active'] < 1 or result['elapsed'] >= 380:
        return ['no active swap at jump']
    failures = []
    if result['reused'] or result['longMoves']:
        failures.append(f"{result['reused']} outgoing views reused, {result['longMoves']} long transitions")
    if result['samples'] < 2 or result['missing'] or result['error'] > 1:
        failures.append('missing or misplaced destination rows')
    offset, index, _, native, top = result['settled']
    if index != 123 or top is None or max(abs(offset - 6150), abs(native - 6150), abs(top)) > 1:
        failures.append('incorrect destination')
    return failures


def score(folder):
    errors = []

    def check(ok, label):
        if not ok:
            errors.append(label)

    def near(value, expected):
        return value is not None and abs(value - expected) <= 1

    if (folder / 'startup.snap').exists():
        text = (folder / 'startup.snap').read_text()
        rows = list(records(text.replace('\\n', '\n')))
        check([r['arm'] for r in rows] == ['sync','rewrite','rewrite','sync'], 'incomplete startup run')
        for r in rows:
            print(r)
            check(r.get('load',-1) >= 0 and r.get('firstVisible',-1) >= 0 and r['frames'] >= 10 and r['misses'] == 0, f'{r["arm"]} startup coverage')

            check(0 < r.get("renders", 0) <= 24, f'{r["arm"]} startup renders')
    if (folder / 'integration.snap').exists():
        text = (folder / 'integration.snap').read_text()
        arms = {(r['arm'],r['mode']):r for r in records(text)}
        for arm in ('sync','exp'):
            for mode in ('animated','sticky','rtl','keyboard'):
                label = f'{arm} {mode}'
                r = arms.get((arm,mode))
                if not r or r.get('error'):
                    check(False, label+' missing or failed')
                    continue
                print(r)
                if mode == 'keyboard':
                    check(r['focus'] and r['height'] > 0 and r.get('hidden'), label+' software keyboard cycle')
                    check(near(r['closed'][4]-r['open'][4],r['height']),label+' keyboard offset')
                    check(near(r['closed'][4],500) and near(r['returned'][4],500),label+' dismissal alignment')
                    check(near(r['raised'][4],388) and near(r['cleared'][4],500),label+' composer adjustment')
                    continue
                if mode == 'rtl' and r['rtl']:
                    # measureInWindow and the actual rendered pixels disagree under system RTL.
                    # Verify the requested index here. The recording must separately pass rtl-video.py.
                    check(r['jump'][1]==33 and r['back'][1]==3,label+' logical indexes')
                    check((folder / 'rtl.mp4').is_file(), label+' recording missing')
                    print('Checking displayed RTL rows separately')
                    continue
                check(r['jump'][1]==33 and near(r['jump'][4],0) and near(r['neighbor'],50),label+' jump')
                check(r['back'][1]==3 and near(r['back'][4],100 if mode=='animated' else 0),label+' return')
                if mode == 'animated':
                    check(near(r['swap'][-1],150),label+' swap')
                    for failure in overlap_failures(r.get('overlap')):
                        check(False,label+' active swap '+failure)
                    if 'landing' in r:
                        check(r['far'][1]==165 and near(r['far'][4],0),label+' far jump')
                        for failure in landing(r['landing'],1650,8250):
                            check(False,label+' reuse '+failure)
                    else:
                        check(r['reused']==[0,0,0],label+' reuse')
                    check(r['prepend'][1]==167 and near(r['prepend'][4],0),label+' prepend')
                if mode == 'sticky':
                    check(all(near(r[k],v) for k,v in [('pin',0),('push',-30),('next',20),('newpin',0)]),label+' pin')
                if mode == 'rtl':
                    check(near(r['initial'][4],0),label+' initial leading edge')
        for arm in ('plain','sync','exp'):
            for stage,first in [('refresh',0),('jump',120)]:
                path=folder/f'{arm}-{stage}.snap'
                if not path.exists():
                    check(False, f'{arm} missing {stage}')
                    continue
                snap=path.read_text()
                if stage == 'refresh':
                    check(f'{arm} refresh 1 settled' in snap,f'{arm} refresh count')
                ids=[int(t) for t in re.findall(r'"Entry (\d+)"',snap)]
                check(ids == list(range(first,first+8)),f'{arm} {stage} accessible rows {ids}')
        if any(r.get('rtl') and r['mode'] == 'rtl' for r in arms.values()) and (folder/'rtl.mp4').is_file():
            import subprocess
            video = Path(__file__).with_name('rtl-video.py')
            check(subprocess.run([sys.executable, str(video), str(folder/'rtl.mp4')]).returncode == 0, 'RTL recording')
    else:
        check((folder/'startup.snap').exists(), 'no evidence')
    for e in errors:
        print('FAIL', e)
    return int(bool(errors))


if __name__ == '__main__':
    sys.exit(score(Path(sys.argv[1])))
