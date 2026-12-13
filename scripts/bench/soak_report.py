"""Summarize an isolated Frame video soak without treating the last cycle as the run."""
import argparse
from bisect import bisect_left, bisect_right
import json
import math
from pathlib import Path
from statistics import median


def read(path):
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines() if line]


def metrics(values):
    if not values:
        return None
    values = sorted(values)
    return {"median": round(median(values), 2), "p95": round(values[math.ceil(.95*len(values))-1], 2),
            "max": round(values[-1], 2)}


def startup_metrics(events):
    # Distinguish a short backoff from a sustained one, and keep earlier
    # recordings without scheduler instrumentation out of the comparison.
    groups = {name: [] for name in ("normal", "brief", "held", "saver")}
    dropped = total = 0
    for event in events:
        budgets = event.get("budgets")
        if not budgets or "startupTotal" not in event or "startupDropped" not in event:
            continue
        if any(b["conserveVideo"] for b in budgets):
            group = "saver"
        elif any(b["slowdownMs"] > 0 for b in budgets):
            group = "held"
        elif any(b.get("highDropRate") for b in budgets):
            group = "brief"
        else:
            group = "normal"
        groups[group].append(event["groupMs"])
        dropped += event["startupDropped"]
        total += event["startupTotal"]
    count = sum(map(len, groups.values()))
    if not count:
        return None
    return {
        "cycles": count, "dropped": dropped, "total": total,
        "dropPercent": round(100*dropped/total, 4) if total else None,
        "groups": {name: {"cycles": len(times), "groupMs": metrics(times)}
                   for name, times in groups.items()},
    }


def preceding_gpu_load(timing, cycles, usage):
    """Compare cycles by system load before the board opened, without sampling the test itself."""
    # The board stays closed for 50 seconds. The end of a video test includes
    # startup, 2.5 seconds of playback and teardown. Use the previous close as
    # the anchor instead of trying to infer the open time from the current end.
    windows = {s["at"]: s["systemGpuPercent"] for s in usage if "at" in s and "systemGpuPercent" in s}
    stamps = sorted(windows)
    if not stamps:
        return None
    groups = {"below30": [], "30to59": [], "atLeast60": []}
    for previous, current in zip(cycles, timing[1:]):
        start = previous.get("at")
        if start is None or current.get("at", 0) - start < 50000:
            continue
        left = bisect_left(stamps, start + 30000)
        right = bisect_right(stamps, start + 45000)
        samples = [windows[t] for t in stamps[left:right]]
        if not samples:
            continue
        gpu = median(samples)
        group = "below30" if gpu < 30 else "30to59" if gpu < 60 else "atLeast60"
        groups[group].append(current)
    result = {}
    for name, events in groups.items():
        dropped = sum(e["dropped"] for e in events)
        total = sum(e["total"] for e in events)
        result[name] = dict(cycles=len(events), groupMs=metrics([e["groupMs"] for e in events]),
                            dropped=dropped, total=total, dropPercent=round(100*dropped/total, 4) if total else None)
    return dict(unmatched=len(timing)-sum(map(len, groups.values())), groups=result)


def idle_memory(cycles, usage):
    # Early recordings used two independent elapsed clocks. Keep that comparison
    # reproducible, but align new samples with the renderer's Date.now() stamps.
    matched = all("at" in row for row in cycles + usage)
    ends = [(c["at"] if matched else c["elapsed"]) / 1000 for c in cycles]
    if ends != sorted(ends):
        raise ValueError("Cycle clock moved backwards")
    hours, windows = {}, {}
    for sample in usage:
        at = sample["at"] / 1000 if matched else sample["elapsed"]
        index = bisect_right(ends, at) - 1
        if index >= 0 and 30 <= at - ends[index] <= 45:
            elapsed = cycles[index]["elapsed"] / 1000 + (at - ends[index])
            hour = max(1, math.ceil(elapsed / 3600))
            hours.setdefault(hour, []).append(sample)
            windows.setdefault(max(1, math.ceil(elapsed / 600)), []).append(sample)
    rows = []
    for hour, samples in sorted(hours.items()):
        roles = sorted({role for s in samples for role in s.get("groupsMiB", {})})
        rows.append({
            "hour": hour, "samples": len(samples),
            "privateMiB": metrics([s["privateMiB"] for s in samples]),
            "groupsMiB": {role: metrics([s["groupsMiB"][role] for s in samples
                                         if role in s.get("groupsMiB", {})]) for role in roles},
        })
    delta = None
    if len(rows) >= 2:
        delta = round(rows[-1]["privateMiB"]["median"] - rows[0]["privateMiB"]["median"], 2)
    ten_minutes = []
    for window, samples in sorted(windows.items()):
        roles = sorted({role for s in samples for role in s.get("groupsMiB", {})})
        ten_minutes.append({
            "endingMinute": window * 10, "samples": len(samples),
            "privateMiB": round(median(s["privateMiB"] for s in samples), 2),
            "groupsMiB": {role: round(median(s["groupsMiB"][role] for s in samples
                                            if role in s.get("groupsMiB", {})), 2) for role in roles},
        })
    return {"clock": "wall" if matched else "approximate", "hours": rows,
            "deltaMiB": delta, "tenMinuteMedians": ten_minutes}


def report(root):
    events, usage = read(root/"events.jsonl"), read(root/"soak.jsonl")
    timing = [e for e in events if e["stage"] == "video"]
    cycles = [e for e in events if e["stage"] == "cycle"]
    finish = [e for e in events if e["stage"] == "soak"]
    completed = bool(len(finish) == 1 and cycles and events[-1]["stage"] == "done"
                     and finish[-1]["cycles"] == len(cycles) == len(timing)
                     and all(c["cycles"] == i for i, c in enumerate(cycles, 1))
                     and not any(e["stage"] == "error" for e in events))
    dropped, total = (sum(e[k] for e in timing) for k in ("dropped", "total"))
    length = usage[-1]["elapsed"]
    return {
        "completed": completed, "last": events[-1]["stage"],
        "minutes": round(finish[-1]["elapsed"]/60000 if finish else length/60, 2),
        "cycles": len(cycles), "groupMs": metrics([e["groupMs"] for e in timing]),
        "startup": startup_metrics(timing),
        "precedingSystemGpuPercent": preceding_gpu_load(timing, cycles, usage),
        "idle": idle_memory(cycles, usage),
        "dropped": dropped, "total": total, "dropPercent": round(dropped*100/total, 4) if total else None,
        "cpuSeconds": usage[-1]["cpuSeconds"], "samples": len(usage),
        **{k: metrics([e[k] for e in usage if k in e]) for k in ("privateMiB", "systemGpuPercent", "systemVramMiB")},
        "privateFirst10min": metrics([e["privateMiB"] for e in usage if 5 <= e["elapsed"] <= 600]),
        "privateLast10min": metrics([e["privateMiB"] for e in usage if e["elapsed"] > length-600]),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    print(json.dumps(report(parser.parse_args().root), indent=2))
