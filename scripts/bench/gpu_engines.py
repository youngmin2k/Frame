"""Attribute Windows GPU engine counters to the benchmark process tree."""
from collections import defaultdict
import ctypes as c
import json
import math
import re
import time
from uuid import UUID

UINT = c.c_uint32
INT = c.c_int32
PTR = c.c_void_p
P = c.POINTER
MIB = 2**20
INSTANCE = re.compile(
    r"pid_(\d+)_luid_0x([0-9a-f]{8})_0x([0-9a-f]{8})_phys_(\d+)_eng_(\d+)_engtype_(\w+)",
    re.IGNORECASE,
)
MORE_DATA = 0x800007D2
NO_SAMPLE = {0x800007D1, 0x800007D5, 0xC0000BBA, 0xC0000BC6}


class AdapterDescription(c.Structure):
    _fields_ = [("name", c.c_wchar * 128), ("vendor", UINT), ("device", UINT),
                ("subsystem", UINT), ("revision", UINT), ("dedicated_video", c.c_size_t),
                ("dedicated_system", c.c_size_t), ("shared_system", c.c_size_t),
                ("luid_low", UINT), ("luid_high", INT), ("flags", UINT)]


class Architecture(c.Structure):
    _fields_ = [("node", UINT), ("tile_based", INT), ("uma", INT), ("coherent_uma", INT)]


class CounterValue(c.Structure):
    _fields_ = [("status", UINT), ("value", c.c_double)]


class CounterItem(c.Structure):
    _fields_ = [("instance", c.c_wchar_p), ("sample", CounterValue)]


def win_api(dll, name, result, *arguments):
    function = getattr(dll, name)
    function.restype, function.argtypes = result, arguments
    return function


def com_call(pointer, slot, result, *arguments):
    table = c.cast(pointer, P(P(PTR))).contents
    return c.WINFUNCTYPE(result, PTR, *arguments)(table[slot])


def release(pointer):
    com_call(pointer, 2, UINT)(pointer)  # IUnknown::Release


def guid(value):
    return (c.c_ubyte * 16).from_buffer_copy(UUID(value).bytes_le)


def adapter_is_uma(adapter):
    try:
        library = c.WinDLL("d3d12.dll")
    except OSError:
        return None
    create = win_api(library, "D3D12CreateDevice", INT, PTR, UINT, PTR, P(PTR))
    device = PTR()
    if create(adapter, 0xb000, guid("189819f1-1db6-4b57-be54-1821339b85f7"), c.byref(device)) < 0:
        return None
    try:
        features = Architecture()
        # ID3D12Device::CheckFeatureSupport, D3D12_FEATURE_ARCHITECTURE, first node.
        check = com_call(device, 13, INT, UINT, PTR, UINT)
        return bool(features.uma) if check(device, 1, c.byref(features), c.sizeof(features)) >= 0 else None
    finally:
        release(device)


def adapters():
    create = win_api(c.WinDLL("dxgi.dll"), "CreateDXGIFactory1", INT, PTR, P(PTR))
    factory = PTR()
    status = create(guid("770aae78-f26f-4dba-a829-253c83d1b387"), c.byref(factory))
    if status < 0:
        raise OSError(f"CreateDXGIFactory1: 0x{status & 0xffffffff:08x}")
    rows = []
    try:
        enumerate_adapter = com_call(factory, 12, INT, UINT, P(PTR))  # IDXGIFactory1::EnumAdapters1
        while True:
            adapter = PTR()
            status = enumerate_adapter(factory, len(rows), c.byref(adapter))
            if status & 0xffffffff == 0x887a0002:  # DXGI_ERROR_NOT_FOUND
                return rows
            if status < 0:
                raise OSError(f"EnumAdapters1: 0x{status & 0xffffffff:08x}")
            try:
                desc = AdapterDescription()
                status = com_call(adapter, 10, INT, P(AdapterDescription))(adapter, c.byref(desc))
                if status < 0:
                    raise OSError(f"GetDesc1: 0x{status & 0xffffffff:08x}")
                software = bool(desc.flags & 2)  # DXGI_ADAPTER_FLAG_SOFTWARE
                rows.append(dict(name=desc.name, luid=f"{desc.luid_high & 0xffffffff:08x}:{desc.luid_low:08x}",
                                 software=software, uma=None if software else adapter_is_uma(adapter),
                                 dedicatedVideoMiB=round(desc.dedicated_video / MIB, 1)))
            finally:
                release(adapter)
    finally:
        release(factory)


def attributed_engines(counters, pids):
    by_engine = defaultdict(float)
    owned = 0
    for instance, value in counters:
        match = INSTANCE.fullmatch(instance)
        if not (match and int(match[1]) in pids and math.isfinite(value) and value >= 0):
            continue
        owned += 1
        if value:
            luid = f"{match[2].lower()}:{match[3].lower()}"
            by_engine[luid, int(match[4]), int(match[5]), match[6].lower()] += value
    engines = [dict(luid=luid, physical=physical, engine=engine, kind=kind, busyPercent=round(value, 3))
               for (luid, physical, engine, kind), value in sorted(by_engine.items())]
    return dict(engines=engines, ownedCounters=owned)


class EngineCounter:
    def __init__(self):
        library = c.WinDLL("pdh.dll")
        open_query = win_api(library, "PdhOpenQueryW", UINT, c.c_wchar_p, c.c_size_t, P(PTR))
        add_counter = win_api(library, "PdhAddEnglishCounterW", UINT, PTR, c.c_wchar_p, c.c_size_t, P(PTR))
        self.collect = win_api(library, "PdhCollectQueryData", UINT, PTR)
        self.read = win_api(library, "PdhGetFormattedCounterArrayW", UINT, PTR, UINT, P(UINT), P(UINT), PTR)
        self.close_query = win_api(library, "PdhCloseQuery", UINT, PTR)
        self.query, self.counter = PTR(), PTR()
        self.check("PdhOpenQuery", open_query(None, 0, c.byref(self.query)))
        status = add_counter(self.query, r"\GPU Engine(*)\Utilization Percentage", 0, c.byref(self.counter))
        if status:
            self.close()
            self.check("PdhAddEnglishCounter", status)

    @staticmethod
    def check(name, status):
        if status:
            raise OSError(f"{name}: 0x{status:08x}")

    def close(self):
        self.close_query(self.query)

    def sample(self, pids):
        status = self.collect(self.query)
        if status in NO_SAMPLE:
            return None
        self.check("PdhCollectQueryData", status)
        size, count = UINT(), UINT()
        buffer = None
        for _ in range(3):
            # PDH_FMT_DOUBLE | PDH_FMT_NOCAP100
            status = self.read(self.counter, 0x8200, c.byref(size), c.byref(count), buffer)
            if status in NO_SAMPLE:
                return None
            if status == MORE_DATA:
                buffer = c.create_string_buffer(size.value)
                continue
            self.check("PdhGetFormattedCounterArray", status)
            if not buffer or not count.value:
                return None
            rows = c.cast(buffer, P(CounterItem))[:count.value]
            valid = [(row.instance, row.sample.value) for row in rows
                     if row.instance and row.sample.status in (0, 1)]
            return attributed_engines(valid, pids) if valid else None
        return None  # Instance count changed while PDH resized the array.


def summarize(samples, windows):
    by_engine = defaultdict(list)
    steady = owned = total = 0
    windows = list(windows)
    coverage = [False] * len(windows)
    for sample in samples:
        total += 1
        for i, (start, end) in enumerate(windows):
            if start <= sample["fromAt"] < sample["at"] <= end:
                steady += 1
                if sample["ownedCounters"]:
                    owned += 1
                    coverage[i] = True
                for engine in sample["engines"]:
                    key = engine["luid"], engine["physical"], engine["engine"], engine["kind"]
                    by_engine[key].append(engine["busyPercent"])
                break
    return dict(samples=total, steadySamples=steady, steadyOwnedSamples=owned,
                playbackWindows=len(windows), coveredWindows=sum(coverage),
                steadyEngines=[dict(luid=luid, physical=physical, engine=engine, kind=kind,
                                    activeSamples=len(values), peakPercent=max(values))
                               for (luid, physical, engine, kind), values in sorted(by_engine.items())])


class GpuProbe:
    def __init__(self, path, case):
        self.path, self.case = path, case
        self.counter, self.error, self.adapter_error = None, None, None
        self.adapters = []
        self.next_sample, self.previous_at = 0, None

    def __enter__(self):
        try:
            self.adapters = adapters()
        except OSError as error:
            self.adapter_error = str(error)
        self.offset = self.path.stat().st_size if self.path.exists() else 0
        self.output = self.path.open("a", encoding="utf8")
        try:
            self.counter = EngineCounter()
        except OSError as error:
            self.error = str(error)
        return self

    def __exit__(self, *_):
        if self.counter:
            self.counter.close()
        self.output.close()

    def sample(self, pids):
        tick = time.monotonic()
        if not self.counter or self.error or tick < self.next_sample:
            return
        self.next_sample = tick + .5
        try:
            result = self.counter.sample(pids)
        except OSError as error:
            self.error = str(error)
            return
        at = time.time_ns() // 1_000_000
        if result is not None and self.previous_at is not None:
            print(json.dumps(dict(name=self.case, fromAt=self.previous_at, at=at, **result)),
                  file=self.output)
        self.previous_at = at if result is not None else None

    def report(self, events):
        windows = [(row["steadyFrom"], row["steadyUntil"]) for row in events if row["stage"] == "video"]
        with self.path.open("rb") as stream:
            stream.seek(self.offset)
            summary = summarize((json.loads(line) for line in stream), windows)
        return dict(adapters=self.adapters, counterError=self.error, adapterError=self.adapter_error,
                    **summary)
