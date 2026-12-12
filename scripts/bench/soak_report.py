"""Summarize an isolated Frame video soak without treating the last cycle as the run."""
import argparse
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


def report(root):
    events, usage = read(root/"events.jsonl"), read(root/"soak.jsonl")
    timing = [e for e in events if e["stage"] == "video"]
    cycles = [e for e in events if e["stage"] == "cycle"]
    finish = [e for e in events if e["stage"] == "soak"]
    completed = bool(finish and events[-1]["stage"] == "done" and finish[-1]["cycles"] == len(cycles) == len(timing))
    dropped, total = (sum(e[k] for e in timing) for k in ("dropped", "total"))
    length = usage[-1]["elapsed"]
    return {
        "completed": completed, "last": events[-1]["stage"],
        "minutes": round(finish[-1]["elapsed"]/60000 if finish else length/60, 2),
        "cycles": len(cycles), "groupMs": metrics([e["groupMs"] for e in timing]),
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
