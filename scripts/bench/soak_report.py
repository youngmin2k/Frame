"""Summarize an isolated Frame video soak without treating the last cycle as the run."""
import argparse
from bisect import bisect_right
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
