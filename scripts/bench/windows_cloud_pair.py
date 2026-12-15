"""Run the Frame conflict test on two Windows hosts using a Syncthing folder."""

import argparse
from contextlib import contextmanager
import ctypes
import hashlib
from io import BytesIO
from ipaddress import ip_address
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from uuid import UUID
import xml.etree.ElementTree as ET
import zipfile

SYNCTHING_VERSION = "v2.2.0"
SYNCTHING_ARCHIVE = f"syncthing-windows-amd64-{SYNCTHING_VERSION}"
SYNCTHING_SHA256 = "b1d231de3656f3f0160f0cac88c6652da8e568827971a7b418b2c07de3184315"
DEVICE_ID = re.compile(r"[A-Z2-7]{7}(?:-[A-Z2-7]{7}){7}")
RELAY_POOL = "https://relays.syncthing.net/endpoint"


class SyncRegistration(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_uint32),
        ("provider_name", ctypes.c_wchar_p),
        ("provider_version", ctypes.c_wchar_p),
        ("root_identity", ctypes.c_void_p),
        ("root_identity_length", ctypes.c_uint32),
        ("file_identity", ctypes.c_void_p),
        ("file_identity_length", ctypes.c_uint32),
        ("provider_id", ctypes.c_ubyte * 16),
    ]


class SyncPolicies(ctypes.Structure):
    _fields_ = [
        ("size", ctypes.c_uint32),
        ("hydration", ctypes.c_uint32),
        ("population", ctypes.c_uint32),
        ("in_sync", ctypes.c_uint32),
        ("hard_links", ctypes.c_uint32),
        ("placeholder_management", ctypes.c_uint32),
    ]


@contextmanager
def registered_root(path, session):
    """Exercise Windows sync-root revision handling with fully hydrated files."""
    api = ctypes.WinDLL("cldapi")
    api.CfRegisterSyncRoot.argtypes = [
        ctypes.c_wchar_p, ctypes.POINTER(SyncRegistration), ctypes.POINTER(SyncPolicies), ctypes.c_int32
    ]
    api.CfRegisterSyncRoot.restype = ctypes.c_int32
    api.CfUnregisterSyncRoot.argtypes = [ctypes.c_wchar_p]
    api.CfUnregisterSyncRoot.restype = ctypes.c_int32

    def check_hresult(operation, status):
        if status < 0:
            raise OSError(f"{operation}: 0x{status & 0xffffffff:08x}")

    identity = ctypes.create_string_buffer(session.bytes_le)
    registration = SyncRegistration(
        ctypes.sizeof(SyncRegistration), "Frame sync QA", "1", ctypes.addressof(identity), 16
    )
    registration.provider_id[:] = UUID("d8e253a4-2057-4134-a27c-a5995db83f8c").bytes_le
    # ALWAYS_FULL hydration and population, with no placeholder or in-sync tracking.
    policies = SyncPolicies(ctypes.sizeof(SyncPolicies), 3, 3, 0, 0, 0)
    check_hresult("CfRegisterSyncRoot", api.CfRegisterSyncRoot(str(path), registration, policies, 0))
    try:
        yield
    finally:
        check_hresult("CfUnregisterSyncRoot", api.CfUnregisterSyncRoot(str(path)))


def client_environment():
    return {
        key: value for key, value in os.environ.items()
        if key not in {"GH_TOKEN", "GITHUB_TOKEN"} and not key.startswith(("ACTIONS_", "ST"))
    }


def prepare(workspace, identity_file):
    workspace.mkdir()
    url = f"https://github.com/syncthing/syncthing/releases/download/{SYNCTHING_VERSION}/{SYNCTHING_ARCHIVE}.zip"
    with urllib.request.urlopen(url, timeout=60) as response:
        archive = response.read()
    if hashlib.sha256(archive).hexdigest() != SYNCTHING_SHA256:
        raise RuntimeError("Syncthing download failed verification")
    with zipfile.ZipFile(BytesIO(archive)) as bundle:
        (workspace / "syncthing.exe").write_bytes(bundle.read(f"{SYNCTHING_ARCHIVE}/syncthing.exe"))
    subprocess.run(
        [workspace / "syncthing.exe", "generate", "--home", workspace / "client", "--no-port-probing"],
        check=True, env=client_environment(), creationflags=subprocess.CREATE_NO_WINDOW,
    )
    configuration = ET.parse(workspace / "client" / "config.xml")
    device = configuration.find("device").get("id")
    if not DEVICE_ID.fullmatch(device):
        raise ValueError("Invalid local Syncthing device ID")
    identity_file.write_text(device, encoding="ascii")


def wait_for_artifact(name, output, timeout):
    deadline = time.monotonic() + timeout
    command = [
        "gh", "run", "download", os.environ["GITHUB_RUN_ID"],
        "-R", os.environ["GITHUB_REPOSITORY"], "--name", name, "--dir", output,
    ]
    while time.monotonic() < deadline:
        result = subprocess.run(command, capture_output=True, text=True, timeout=30)
        if result.returncode == 0:
            return
        time.sleep(4)
    raise TimeoutError(f"Timed out waiting for workflow artifact {name}: {result.stderr.strip()}")


def relay_address(uri):
    parsed = urllib.parse.urlsplit(uri)
    identity = urllib.parse.parse_qs(parsed.query).get("id", [])
    if (parsed.scheme != "relay" or not parsed.hostname or not parsed.port
            or not ip_address(parsed.hostname).is_global
            or parsed.username or len(identity) != 1 or not DEVICE_ID.fullmatch(identity[0])):
        raise ValueError("Expected an authenticated public Syncthing relay")
    return parsed.hostname, parsed.port


def choose_relays():
    with urllib.request.urlopen(RELAY_POOL, timeout=15) as response:
        candidates = json.load(response)["relays"]
    relays = []
    for entry in candidates[:20]:
        uri = entry["url"]
        try:
            with socket.create_connection(relay_address(uri), timeout=1.5):
                relays.append(uri)
        except (OSError, ValueError):
            continue
        if len(relays) == 3:
            break
    if not relays:
        raise RuntimeError("No public Syncthing relay could be reached")
    print(json.dumps(relays, separators=(",", ":")))


def configure(workspace, root, session, own_id, other_id, relays):
    file = workspace / "client" / "config.xml"
    tree = ET.parse(file)
    config = tree.getroot()
    for folder in config.findall("folder"):
        config.remove(folder)
    config.find("device").set("name", "Frame QA")
    other = ET.SubElement(config, "device", id=other_id, name="Frame QA peer")
    folder = ET.SubElement(config, "folder", {
        "id": session.hex, "path": str(root), "type": "sendreceive", "rescanIntervalS": "3",
        "fsWatcherEnabled": "false", "ignorePerms": "true",
    })
    for device in [own_id, other_id]:
        ET.SubElement(folder, "device", id=device)
    options = config.find("options")
    for address in options.findall("listenAddress"):
        options.remove(address)
    for relay in relays:
        relay_address(relay)
        ET.SubElement(other, "address").text = relay
        ET.SubElement(options, "listenAddress").text = relay
    for name in ["globalAnnounceEnabled", "localAnnounceEnabled", "natEnabled", "startBrowser", "crashReportingEnabled",
                 "announceLANAddresses"]:
        options.find(name).text = "false"
    tree.write(file, encoding="utf-8")
    return config.findtext("gui/apikey")


def await_connection(process, api_key, remote):
    request = urllib.request.Request(
        "http://127.0.0.1:8384/rest/system/connections", headers={"X-API-Key": api_key},
    )
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Syncthing exited with {process.returncode}")
        try:
            with urllib.request.urlopen(request, timeout=3) as response:
                peer = json.load(response)["connections"].get(remote, {})
            if peer.get("connected"):
                return peer["type"]
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(1)
    raise TimeoutError("Syncthing did not connect to the other Windows runner")


def check(workspace, test_exe, role, session, evidence):
    other = "peer" if role == "host" else "host"
    attempt = os.environ["GITHUB_RUN_ATTEMPT"]
    relays = json.loads(os.environ["FRAME_CLOUD_RELAYS"])
    if not isinstance(relays, list) or not 1 <= len(relays) <= 3:
        raise ValueError("Expected one to three shared relay addresses")
    own_id = (workspace / "device.txt").read_text(encoding="ascii")
    other_config = workspace / "other"
    wait_for_artifact(f"cloud-device-{other}-{attempt}", other_config, 180)
    other_id = (other_config / "device.txt").read_text(encoding="ascii")
    if not DEVICE_ID.fullmatch(other_id) or other_id == own_id:
        raise ValueError("The other runner must present its own Syncthing device ID")

    with tempfile.TemporaryDirectory(prefix="frame-cloud-pair-") as scratch:
        root = Path(scratch) / "sync"
        root.mkdir()
        api_key = configure(workspace, root, session, own_id, other_id, relays)
        env = client_environment()
        env.update(FRAME_TEST_CLOUD_ROOT=str(root), FRAME_TEST_CLOUD_SESSION=str(session),
                   FRAME_TEST_CLOUD_ROLE=role)
        env.pop("FRAME_TEST_CLOUD_REHEARSAL", None)
        with registered_root(root, session), tempfile.TemporaryFile(mode="w+b") as sync_log:
            # Run in the foreground so terminate() shuts down the process that owns the sync root.
            sync_env = dict(env, STMONITORED="1")
            process = subprocess.Popen(
                [workspace / "syncthing.exe", "serve", "--home", workspace / "client",
                 "--no-restart", "--no-upgrade", "--no-browser", "--log-file", "-"],
                env=sync_env, stdout=sync_log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW,
            )
            try:
                transport = await_connection(process, api_key, other_id)
                print(f"Connected to remote Syncthing device over {transport}", flush=True)
                test = subprocess.run(
                    [test_exe, "cloud_pair_rejects_stale_save", "--ignored", "--nocapture"],
                    env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=480,
                )
                print(test.stdout, end="", flush=True)
                test.check_returncode()
                confirmed = "Verified winning board " if role == "host" else "Stale edit rejected and peer copy "
                hydration = re.search(r"Verified on-demand cloud board ([0-9a-f]{64}) from " + other + r"\.", test.stdout)
                if ("test result: ok. 1 passed;" not in test.stdout or confirmed not in test.stdout
                        or hydration is None):
                    raise RuntimeError("The Windows conflict test did not run")
                report = {
                    "role": role, "session": str(session), "transport": transport, "result": "pass",
                    "archive_sha256": hydration.group(1),
                }
                if role == "peer":
                    # Keep serving the final receipt until the host confirms it was received.
                    host_result = workspace / "host-result"
                    wait_for_artifact(f"cloud-result-host-{attempt}", host_result, 180)
                    host = json.loads((host_result / evidence.name).read_text(encoding="utf-8"))
                    if (host["role"], host["session"], host["result"], host["archive_sha256"]) != (
                        "host", report["session"], "pass", report["archive_sha256"],
                    ):
                        raise RuntimeError("Windows clients did not verify the same on-demand board")
                evidence.write_text(json.dumps(report), encoding="utf-8")
            finally:
                process.terminate()
                process.wait(timeout=15)
                if not evidence.exists():
                    sync_log.seek(0)
                    print(sync_log.read().decode("utf-8", errors="replace")[-8000:])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("workspace", type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("prepare")
    commands.add_parser("select-relays")
    run = commands.add_parser("check")
    run.add_argument("role", choices=["host", "peer"])
    run.add_argument("session", type=UUID)
    run.add_argument("test_exe", type=Path)
    run.add_argument("evidence", type=Path)
    args = parser.parse_args()
    workspace = args.workspace.resolve()
    if args.command == "prepare":
        prepare(workspace, workspace / "device.txt")
    elif args.command == "select-relays":
        choose_relays()
    else:
        check(workspace, args.test_exe.resolve(), args.role, args.session, args.evidence)


if __name__ == "__main__":
    main()
