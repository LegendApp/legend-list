#!/usr/bin/env python3
"""Summarize Android final-check runs.

usage: summarize.py RUN_DIR [RUN_DIR ...] [--json]
  RUN_DIR holds session.logcat and optionally launches.json to select launches with role keep*.
Prints functional failures per launch, then per-arm values (each kept launch in turn order) for the
interact checks or the memory stages. Any missing sample or failed check exits nonzero.
"""
import json, os, re, statistics, sys
from collections import defaultdict

TAG = re.compile(r"I/ReactNativeJS\(\s*(\d+)\): ListAF (\d+) (\w+) (\w+) (.*)$")
GAP_PX = 2  # the native observer reports physical pixels


def parse(lines):
    runs = {}
    for line in lines:
        m = TAG.search(line.rstrip())
        if not m:
            continue
        pid, turn, arm, group, rest = m.groups()
        if pid in runs and (runs[pid]["turn"], runs[pid]["arm"], runs[pid]["group"]) != (int(turn), arm, group):
            raise ValueError(f"Ambiguous process {pid}, separate the logs by launch")
        r = runs.setdefault(pid, {"pid": pid, "turn": int(turn), "arm": arm, "group": group, "events": [], "flags": [], "done": False, "fail": None})
        if rest.startswith("{"):
            try:
                r["events"].append(json.loads(rest))
            except ValueError:
                r["flags"].append("BADJSON")
        elif rest == "DONE":
            r["done"] = True
        elif rest.startswith("FAIL"):
            r["fail"] = rest
        elif not rest.startswith("SNAP"):
            r["flags"].append(rest)
    return runs


def stage(r, name):
    return [e for e in r["events"] if e.get("stage") == name]


def one(r, name):
    s = stage(r, name)
    return s[0] if s else None


def aligned(j, motion_end=False):
    """Check native coverage and the measured target in the same physical pixels."""
    strict = j["okEnd" if motion_end else "ok"]
    field = "targetAtEndPx" if motion_end else "targetPx"
    if field not in j:
        return strict  # Offset jumps, end jumps and older logs lack a target view.
    top = j[field]
    if top is None or abs(top) > GAP_PX:
        return False
    if strict:
        return True
    # Yoga and Android can round opposite edges of a row in different directions.
    # A clipped predecessor only counts with direct evidence that the target is flush.
    edge = j["end" if motion_end else "settled"]
    index = int(j["name"][5:])
    return (index > 0 and edge.get("first") == f"bench/{index - 1}" and
            (edge.get("top") or 0) < -GAP_PX and edge.get("gap", GAP_PX + 1) <= GAP_PX)


def interact_failures(r):
    """Functional findings for one interact launch. Each item is (check, detail)."""
    out = []
    if r["fail"] or not r["done"]:
        out.append(("run", r["fail"] or "no DONE"))
    expected = {"nestedWalk": 1, "nestedSteps": 1, "jump": 11, "end": 1}
    if r["group"] == "interact":
        expected.update(nestedFling=1, nestedHWalk=1, nestedRecycle=1, gesture=4, swipe=2, fling=2)
    for name, count in expected.items():
        if len(stage(r, name)) != count:
            out.append(("incomplete", f"expected {count} {name} records"))
    if r["flags"]:
        out.append(("flags", str(r["flags"])))
    jump_names = ["index1500", "index40", "index900", "index1880", "index0", "index1200",
                  "index1210", "index300", "end", "index1000", "offset0"]
    if [j["name"] for j in stage(r, "jump")] != jump_names:
        out.append(("incomplete", "wrong jump sequence"))
    w = one(r, "nestedWalk")
    if w:
        if w["walk"]["frames"] <= 0:
            out.append(("nestedWalk", "no drawn frames"))
        if w["walk"].get("misses"):
            out.append(("nestedWalk", f"{w['walk']['misses']} of {w['walk']['frames']} drawn frames uncovered, worst {w['walk']['worst']} px"))
        s = w["settled"]
        if s.get("first") != w["expectFirst"] or abs((s.get("top") or 0) - w["expectTopPx"]) > GAP_PX or s.get("gap", 0) > GAP_PX:
            out.append(("nestedWalkLanding", f"{s.get('first')} top {s.get('top')} gap {s.get('gap')}, expected {w['expectFirst']} top {w['expectTopPx']}"))
    st = one(r, "nestedSteps")
    if st:
        f = st["fields"]
        if [s[f.index("i")] for s in st["steps"]] != list(range(1, 41)):
            out.append(("nestedSteps", "expected 40 steps"))
        bad = [dict(zip(f, s)) for s in st["steps"] if s[f.index("gap")] is None or s[f.index("gap")] > GAP_PX]
        if bad:
            out.append(("nestedSteps", f"{len(bad)} of {len(st['steps'])} steps uncovered: " + ", ".join(f"step {b['i']} gap {b['gap']} px first {b['first']} last {b['last']}" for b in bad[:6])))
    h = one(r, "nestedHWalk")
    if h:
        if h["misses"]:
            out.append(("nestedHWalk", f"{h['misses']} misses, worst {h['worstGap']} dp"))
        hs = h["hSettled"]
        if hs.get("first") != h["expectFirst"] or abs((hs.get("firstX") or 0) - h["expectFirstX"]) > 1:
            out.append(("nestedHWalkLanding", f"{hs.get('first')} at {hs.get('firstX')}, expected {h['expectFirst']} at {h['expectFirstX']}"))
    rc = one(r, "nestedRecycle")
    if rc:
        if len(rc["farRows"]) != 3:
            out.append(("incomplete", "expected three recycled horizontal lists"))
        for f in rc["farRows"]:
            if f.get("missingHost") or f.get("gap", 0) > 1 or f.get("firstX") not in (0, 0.0) or f.get("first") != f"{f.get('r')}:0":
                out.append(("nestedRecycle", f"row {f.get('r')} shows {f.get('first')} at {f.get('firstX')} gap {f.get('gap')} (x {f.get('x')})"))
    for name in ("nestedFling",):
        fl = one(r, name)
        if fl and (not fl["moved"] or fl.get("misses")):
            out.append((name, f"{fl['misses']} of {fl['frames']} frames uncovered, worst {fl['worst']} px"))
    for g in stage(r, "gesture"):
        if g.get("error"):
            out.append((f"gesture:{g.get('name')}", g["error"]))
        elif g.get("misses"):
            out.append((f"gesture:{g['name']}", f"{g['misses']} misses, worst {g.get('worst', g.get('worstGap'))}"))
        elif not g.get("moved"):
            out.append((f"gesture:{g['name']}", "did not move"))
    for j in stage(r, "jump"):
        # On the quiet Release emulator, allow 700 ms of motion plus the
        # fixture's 500 ms stillness check. A late correct landing still costs time.
        if j["name"] == "index1000" and r["group"] == "interact" and r.get("quiet") is True:
            if not 0 < j.get("ms", 0) <= 1200:
                out.append(("jumpTime:index1000", f"{j.get('ms')} ms including 500 ms quiet"))
        if not aligned(j, motion_end=True):
            out.append((f"motionEnd:{j['name']}", f"off target at motion end {j.get('targetAtEndPx')} px"))
        if j["frames"] <= 0:
            out.append((f"jump:{j['name']}", "no drawn frames"))
        if not aligned(j):
            out.append((f"jump:{j['name']}", f"settled {j.get('settled')} target {j.get('targetPx')} px"))
        if j.get("misses"):
            out.append((f"jumpFrames:{j['name']}", f"{j['misses']} of {j['frames']} frames uncovered, worst {j['worst']} px"))
    for name in ("fling", "swipe"):
        for f in stage(r, name):
            if f.get("misses"):
                out.append((f"{name}:{f['name']}", f"{f['misses']} of {f['frames']} frames uncovered, worst {f['worst']} px"))
            if not f.get("moved"):
                out.append((f"{name}:{f['name']}", "did not move"))
    return out


def memory_failures(r):
    out = []
    if r["fail"] or not r["done"]:
        out.append(("run", r["fail"] or "no DONE"))
    for name in MEMORY_STAGES:
        if r["group"] == "chatOnly" and name in ("feedMount", "scan", "repeat", "jumps", "feedUnmount"):
            continue
        if name.startswith("collected") and "heap" not in (one(r, "warm") or {}):
            continue
        entry = one(r, name)
        if not entry or not entry.get("pss"):
            out.append(("incomplete", name))
            continue
        if name in ("scan", "repeat", "jumps", "prepend", "stream"):
            activity = entry["activity"]
            if not activity["frames"] or activity["misses"]:
                out.append((name, f"{activity['misses']} misses in {activity['frames']} frames"))
        if name in ("chatMount", "prepend", "stream") and r["arm"] == "rewrite":
            limit = {"chatMount": 18, "prepend": 4, "stream": 96}[name]
            renders = entry.get("renders")
            mounted = entry.get("settled" if name == "chatMount" else "activity", {}).get("maxMounted")
            if type(renders) is not int or not 0 < renders <= limit:
                out.append((name + "Renders", f"{renders} renders, limit {limit}"))
            if type(mounted) is not int or not 0 < mounted <= 20:
                out.append((name + "Mounted", f"{mounted} mounted, limit 20"))
        if name == "stream":
            tail = entry["settled"]
            if tail["last"] != "bench/10007/44" or abs(tail["bottom"]) > GAP_PX:
                out.append(("stream", "last row not aligned"))
    for flag in r["flags"]:
        if flag != "TAIL_MISSED" or not any(label == "stream" for label, _ in out):
            out.append(("flag", flag))
    return out


INTERACT_METRICS = ["frames", "misses", "worst", "drops", "slow", "interval50", "interval95", "interval99", "duration50", "duration95", "duration99", "maxMounted"]


def interact_rows(r):
    """(label, value) pairs for per-arm comparison."""
    rows = []
    w = one(r, "nestedWalk")
    if w:
        rows += [(f"nestedWalk {k}", w["walk"].get(k)) for k in INTERACT_METRICS]
    st = one(r, "nestedSteps")
    if st:
        gi = st["fields"].index("gap")
        rows.append(("nestedSteps uncovered steps", sum(1 for s in st["steps"] if (s[gi] or 0) > GAP_PX)))
        rows.append(("nestedSteps worst gap px", max((s[gi] or 0) for s in st["steps"])))
    for name in ("nestedFling",):
        f = one(r, name)
        if f:
            rows += [(f"{name} {k}", f.get(k)) for k in ["moved"] + INTERACT_METRICS]
    for g in stage(r, "gesture"):
        rows += [(f"gesture {g.get('name')} {k}", g.get(k)) for k in ("moved", "misses", "worst", "worstGap", "interval95", "duration95") if g.get(k) is not None]
    for j in stage(r, "jump"):
        rows += [(f"jump {j['name']} aligned", aligned(j)), (f"jump {j['name']} at motion end", aligned(j, True))]
        rows += [(f"jump {j['name']} {k}", j.get(k)) for k in ("ok", "targetAtEndPx", "targetPx", "ms", "frames", "misses", "worst", "interval95", "duration95", "drops", "maxMounted")]
    for name in ("fling", "swipe"):
        for f in stage(r, name):
            rows += [(f"{name} {f['name']} {k}", f.get(k)) for k in ["moved", "ms", "cpu"] + INTERACT_METRICS if f.get(k) is not None]
    return rows


MEMORY_STAGES = ["warm", "feedMount", "scan", "repeat", "jumps", "feedUnmount", "chatMount", "prepend", "stream", "chatUnmount", "idle0s", "idle2s", "idle5s", "idle10s", "collected0", "collected1", "collected2"]


def memory_rows(r):
    rows = []
    by = {e["stage"]: e for e in r["events"] if "stage" in e}
    for s in MEMORY_STAGES:
        e = by.get(s)
        if not e:
            continue
        rows.append((f"{s} pss KiB", e.get("pss")))
        rows.append((f"{s} privateDirty KiB", e.get("privateDirty")))
        for key, label in (("nativeAllocated", "native allocated"), ("javaUsed", "Java used")):
            if e.get(key) is not None:
                rows.append((f"{s} {label} KiB", round(e[key])))
        heap = e.get("heap") or {}
        if "hermes_allocatedBytes" in heap:
            rows.append((f"{s} hermes allocated KiB", round(heap["hermes_allocatedBytes"] / 1024)))
        if "hermes_heapSize" in heap:
            rows.append((f"{s} hermes heap KiB", round(heap["hermes_heapSize"] / 1024)))
        for k in ("cpu", "renders", "ready"):
            if e.get(k) is not None:
                rows.append((f"{s} {k}", round(e[k], 1) if isinstance(e[k], float) else e[k]))
        a = e.get("activity") or {}
        for k in ("misses", "worst", "interval95", "duration95", "duration99", "drops", "maxMounted"):
            if a.get(k) is not None:
                rows.append((f"{s} {k}", a[k]))
    scan = by.get("scan", {}).get("activity", {}).get("maxMounted")
    repeat = by.get("repeat", {})
    mounted = repeat.get("activity", {}).get("maxMounted")
    if mounted is not None and scan is not None:
        rows.append(("repeat extra mounted vs scan", mounted - scan))
    reset = by.get("reset", {})
    if "maxMounted" in reset.get("settled", {}):
        rows.append(("reset maxMounted", reset["settled"]["maxMounted"]))
    start = (reset.get("heap") or {}).get("hermes_totalAllocatedBytes")
    end = (repeat.get("heap") or {}).get("hermes_totalAllocatedBytes")
    if start is not None and end is not None:
        rows.append(("repeat Hermes allocations KiB", round((end - start) / 1024)))
    return rows


def kept(run_dir, runs):
    path = os.path.join(run_dir, "launches.json")
    if not os.path.exists(path):
        return runs
    with open(path) as f:
        kept_launches = [row for row in json.load(f) if row.get("role", "").startswith("keep")]
    keep = {str(row["pid"]): row.get("quiet") for row in kept_launches}
    for launch in kept_launches:
        r = runs.get(str(launch["pid"]))
        if not r or any(r[k] != launch[k] for k in ("turn", "arm", "group")):
            raise ValueError(f"Missing or mismatched launch in {run_dir}")
    if not keep or not keep.keys() <= runs.keys():
        raise ValueError(f"Missing kept launches in {run_dir}")
    for p, r in runs.items():
        r["quiet"] = keep.get(p)
    return {p: r for p, r in runs.items() if p in keep}


def collect(dirs):
    runs = {}
    for d in dirs:
        with open(os.path.join(d, "session.logcat"), errors="replace") as log:
            selected = kept(d, parse(log))
        if not selected:
            raise ValueError(f"No ListAF captures in {d}")
        for pid, r in selected.items():
            if r["group"] not in ("interact", "present", "feedChat", "chatOnly"):
                raise ValueError(f"Unknown workload {r['group']}")
            r["dir"] = d
            runs[(d, pid)] = r
    return sorted(runs.values(), key=lambda r: (r["dir"], r["turn"]))


def fmt(v):
    if isinstance(v, bool):
        return "ok" if v else "FAIL"
    if isinstance(v, float):
        return f"{v:.1f}"
    return "-" if v is None else str(v)


def report(runs, as_json=False):
    result = {"runs": [], "table": defaultdict(lambda: defaultdict(list))}
    for r in runs:
        memory = r["group"] in ("feedChat", "chatOnly")
        fails = memory_failures(r) if memory else interact_failures(r)
        result["runs"].append({"turn": r["turn"], "arm": r["arm"], "group": r["group"], "pid": r["pid"], "dir": r["dir"], "quiet": r.get("quiet"), "failures": fails})
        for label, value in (memory_rows(r) if memory else interact_rows(r)):
            group = r["group"] if memory else r["group"]
            result["table"][f"{group} | {label}"][r["arm"]].append(value)
    if as_json:
        print(json.dumps({"runs": result["runs"], "table": {k: dict(v) for k, v in result["table"].items()}}, indent=1))
        return result
    for run in result["runs"]:
        quiet = {True: "quiet", False: "NOT QUIET: timings unusable", None: "load gate not recorded"}[run["quiet"]]
        head = f"turn {run['turn']} {run['arm']:7} {run['group']:8} pid {run['pid']} ({quiet})"
        if not run["failures"]:
            print(f"PASS {head}")
        for check, detail in run["failures"]:
            print(f"FAIL {head} {check}: {detail}")
    print(f"\n{'check':58} {'rewrite (per launch)':32} | sync (per launch)")
    for label, arms in result["table"].items():
        cols = []
        for arm in ("rewrite", "sync"):
            vals = arms.get(arm, [])
            nums = [v for v in vals if isinstance(v, (int, float)) and not isinstance(v, bool)]
            med = f" med {statistics.median(nums):.1f}" if len(nums) > 1 else ""
            cols.append(" ".join(fmt(v) for v in vals) + med)
        print(f"{label:58} {cols[0]:32} | {cols[1]}")
    return result


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--json"]
    if not args:
        sys.exit(__doc__)
    result = report(collect(args), "--json" in sys.argv)
    sys.exit(int(any(run["failures"] for run in result["runs"])))
