"""Real authenticated routes with synthetic job handlers and per-test storage."""
import threading
from contextlib import contextmanager

import pytest

from ao_worker import app, download_config, download_resolver
from conftest import TOKEN, Client, NoNetwork
from test_external_tool_install import setup


@pytest.fixture
def local_worker(tmp_path, monkeypatch):
    for key in ("AO_TOOLS_DIR", "AO_MODELS_DIR", "AO_CONFIG_DIR"):
        directory = tmp_path / key
        directory.mkdir(mode=0o700)
        monkeypatch.setenv(key, str(directory))
    monkeypatch.setattr(download_config, "_config", None)
    monkeypatch.delenv("AO_EXTERNAL_DOWNLOAD_LOCATION", raising=False)
    dispatched = []

    def record(job, ctx):
        dispatched.append(job.type)
        return {}

    monkeypatch.setitem(app.HANDLERS, "audio.transcribe", record)
    monkeypatch.setitem(app.HANDLERS, "model.prepare", record)

    @contextmanager
    def start():
        server = app.make_server(TOKEN)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            network = NoNetwork(monkeypatch)
            port = server.server_address[1]
            network.allowed_ports.add(port)
            yield Client(f"http://127.0.0.1:{port}"), network
        finally:
            server.manager.shutdown()
            server.tool_manager.shutdown()
            server.shutdown()
            server.server_close()
            thread.join()

    return start, dispatched


def _request(tmp_path):
    return {
        "type": "audio.transcribe", "input": str(tmp_path / "synthetic-audio.wav"),
        "output": str(tmp_path / "output"), "params": {"model": "tiny"},
    }


def test_default_retains_generic_http_transcription(local_worker, tmp_path):
    start, dispatched = local_worker
    assert download_config.initialize().mode == "internal"
    with start() as (client, network):
        status, body = client.request("POST", "/jobs", _request(tmp_path))
        assert status == 202
        assert client.wait(body["id"])["status"] == "done"
        assert dispatched == ["audio.transcribe"]
        assert not network.attempts


@pytest.mark.parametrize("mode", ["external", "unavailable"])
def test_external_modes_reject_generic_transcription_before_dispatch(local_worker, setup, tmp_path, monkeypatch, mode):
    start, dispatched = local_worker
    location, _, _, receipts, _, _ = setup
    if mode == "external":
        monkeypatch.setattr(download_config, "_config", download_config.DownloadConfig(mode, location, receipts.directory))
    else:
        monkeypatch.setenv("AO_EXTERNAL_DOWNLOAD_LOCATION", "{invalid")
        assert download_config.initialize().mode == "unavailable"
    with start() as (client, network):
        assert client.request("POST", "/jobs", _request(tmp_path), token=None)[0] == 401
        status, body = client.request("POST", "/jobs", _request(tmp_path))
        assert status == 503
        assert body["error"] == {"code": "TOOL_UNAVAILABLE", "message": download_resolver.UNAVAILABLE}
        assert dispatched == []
        status, body = client.request("POST", "/model-preparations", {"model": "tiny", "job": "a" * 32})
        assert status == 202
        assert client.wait(body["id"])["status"] == "done"
        assert dispatched == ["model.prepare"]
        assert not (tmp_path / "output").exists()
        assert not network.attempts


def test_external_ocr_catalogue_omits_system_tesseract_promise(local_worker, setup, monkeypatch):
    start, _ = local_worker
    location, _, _, receipts, _, _ = setup
    monkeypatch.setattr(download_config, "_config", download_config.DownloadConfig("external", location, receipts.directory))
    with start() as (client, network):
        status, body = client.request("GET", "/tools")
        assert status == 200
        tesseract = next(part for tool in body["tools"] for part in tool["components"] if part["id"] == "tesseract")
        assert not tesseract["available"]
        assert "No tesseract build is published" in tesseract["unavailableReason"]
        assert "already installed on this computer is used" not in tesseract["unavailableReason"]
        assert not network.attempts
