"""Synthetic HTTP lifecycle across external storage, install, receipts and runtime."""
import hashlib
import io
import json
import shlex
import shutil
import threading
import zipfile
from dataclasses import replace
from pathlib import Path

from ao_worker import app, download_config, toolpins
from conftest import TOKEN, Client, NoNetwork
from test_external_tool_install import setup


def _archive(name, content):
    memory = io.BytesIO()
    with zipfile.ZipFile(memory, "w") as archive:
        archive.writestr(name, content)
    return memory.getvalue()


def _tool(client):
    status, body = client.request("GET", "/tools")
    assert status == 200
    return next(item for item in body["tools"] if item["id"] == "ffmpeg")


def _action(client, action):
    status, response = client.request("POST", f"/tools/ffmpeg/{action}")
    assert status == 202
    return client.wait(response["id"])


def test_external_download_lifecycle_uses_only_verified_artifacts(setup, tmp_path, monkeypatch):
    location, component, _, _, replies, requests = setup
    drive = Path(location.folder_path)
    config = tmp_path / "settings"
    config.mkdir(mode=0o700)
    receipts = config / "external-download-receipts"
    models = tmp_path / "internal-models"
    models.mkdir()

    def identity(directory):
        return {"inode": str(directory.stat().st_ino), "birthSec": "1", "birthNsec": "56"}

    # The fixture simulates Darwin volume/birth values; enrolment paths, marker and inode checks are real.
    descriptor = {
        "version": 1, "mode": "external", "folder": str(drive), "volume": location.volume_uuid,
        "marker": location.marker, "root": identity(drive), "tools": identity(drive / "tools"),
        "models": identity(drive / "models"),
    }
    def birth(info):
        return 1_000_000_056

    from ao_worker import download_storage
    monkeypatch.setattr(download_storage, "_birth_ns", birth)
    monkeypatch.setattr(download_config, "_config", None)
    monkeypatch.setenv("AO_CONFIG_DIR", str(config))
    monkeypatch.setenv("AO_MODELS_DIR", str(models))
    monkeypatch.setenv("AO_EXTERNAL_DOWNLOAD_LOCATION", json.dumps(descriptor))
    choice = download_config.initialize()
    assert choice.mode == "external" and choice.receipt_root == receipts

    runs = tmp_path / "verified-runs"
    shell_log = f"printf '%s\\n' \"$0\" >> {shlex.quote(str(runs))}\n"
    programs = {
        "ffmpeg": "#!/bin/sh\n" + shell_log + "for last do :; done\nprintf 'synthetic proxy' > \"$last\"\n",
        "ffprobe": "#!/bin/sh\n" + shell_log + """printf '%s\\n' '{"streams":[{"codec_type":"video","width":16,"height":16}],"format":{"duration":"1"}}'
""",
    }
    plans = []
    for original, (name, script) in zip(component.downloads["macos-arm64"], programs.items(), strict=True):
        data = _archive(name, script)
        plans.append(replace(original, size=len(data), sha256=hashlib.sha256(data).hexdigest()))
        replies[original.url] = data
    monkeypatch.setitem(toolpins.COMPONENTS, "ffmpeg", replace(component, downloads={"macos-arm64": tuple(plans)}))

    shadow_runs = tmp_path / "untrusted-runs"
    shadow = tmp_path / "shadow"
    shadow.mkdir()
    script = f"#!/bin/sh\nprintf 'unexpected' > {shlex.quote(str(shadow_runs))}\n"
    for name in programs:
        program = shadow / name
        program.write_text(script)
        program.chmod(0o700)
    monkeypatch.setenv("PATH", str(shadow))
    monkeypatch.setenv("AO_TOOLS_DIR", str(shadow))

    source = tmp_path / "synthetic.mp4"
    source.write_bytes(b"synthetic input")
    output = tmp_path / "proxy.mp4"
    server = app.make_server(TOKEN)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        network = NoNetwork(monkeypatch)
        port = server.server_address[1]
        network.allowed_ports.add(port)
        client = Client(f"http://127.0.0.1:{port}")
        assert client.request("POST", "/tools/ffmpeg/install", token=None)[0] == 401
        assert requests == []
        assert not _tool(client)["installed"]
        assert _action(client, "install")["result"]["installed"] == ["ffmpeg"]
        assert requests == [pin.url for pin in plans]
        assert _tool(client)["installed"] and _tool(client)["usable"]

        result = client.run("video.proxy", str(source), str(output))
        assert result["status"] == "done"
        assert output.read_bytes() == b"synthetic proxy"
        launched = [Path(path) for path in runs.read_text().splitlines()]
        assert [path.name for path in launched] == ["ffprobe", "ffmpeg", "ffprobe"]
        assert all(path.is_relative_to(receipts) and not path.exists() for path in launched)

        held = drive.with_name("unplugged")
        drive.rename(held)
        shutil.copytree(held, drive)
        replacement_tools = drive / "tools"
        for name in programs:
            (replacement_tools / name).write_text(script)
            (replacement_tools / name).chmod(0o700)
        replacement_files = {path.name: path.read_bytes() for path in replacement_tools.iterdir()}
        assert not _tool(client)["available"]
        assert _action(client, "install")["error"]["code"] == "TOOL_UNAVAILABLE"
        refused = client.run("video.proxy", str(source), str(tmp_path / "refused.mp4"))
        assert refused["status"] == "failed"
        assert not (tmp_path / "refused.mp4").exists()
        assert [Path(path) for path in runs.read_text().splitlines()] == launched
        assert not shadow_runs.exists()
        assert requests == [pin.url for pin in plans] and not network.attempts
        assert {path.name: path.read_bytes() for path in replacement_tools.iterdir()} == replacement_files

        drive.rename(drive.with_name("substitute"))
        held.rename(drive)
        orphan = drive / "tools" / (".ao-artifact-" + "f" * 32)
        orphan.write_bytes(b"unreceipted")
        assert _action(client, "remove")["result"]["removed"] == ["ffmpeg"]
        assert list((drive / "tools").iterdir()) == [orphan]
        assert orphan.read_bytes() == b"unreceipted"
        assert not _tool(client)["installed"]
        assert requests == [pin.url for pin in plans] and not network.attempts
    finally:
        server.manager.shutdown()
        server.tool_manager.shutdown()
        server.shutdown()
        server.server_close()
        thread.join()
