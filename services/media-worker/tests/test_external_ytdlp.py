import hashlib
import io
import stat
import urllib.error
from contextlib import contextmanager

import pytest

from ao_worker import download
from ao_worker.external_tool_receipts import ArtifactPin, ReceiptError, ToolReceipts
from ao_worker.external_ytdlp import install_external_ytdlp, stage_external_ytdlp
from ao_worker.jobs import JobCancelled


class Artifacts:
    binding_id = "a" * 64
    component = "tools"

    def __init__(self):
        self.files = {}
        self.opened = []
        self.after_store = lambda: None

    def volume_space(self):
        return 1, 2**32

    def store(self, source, *, size, sha256):
        name = f".ao-artifact-{len(self.files):032x}"
        self.files[name] = source.read()
        self.after_store()
        return name

    @contextmanager
    def open_file(self, name):
        self.opened.append(name)
        yield io.BytesIO(self.files[name])


class OfficialRelease:
    tag = "2026.12.10"
    data = b"official program"
    checksum_data = None

    def __init__(self):
        self.calls = []

    def head(self, opener, request, cancelled):
        assert request.get_method() == "HEAD"
        assert request.full_url == download.YTDLP_RELEASES + "latest/download/SHA2-256SUMS"
        self.calls.append(request.full_url)
        location = download.YTDLP_RELEASES + f"download/{self.tag}/SHA2-256SUMS"
        raise urllib.error.HTTPError(request.full_url, 302, "redirect", {"Location": location}, None)

    def fetch(self, url, dest, *, sha256, size, hosts, max_bytes, progress=None, cancelled=None):
        self.calls.append(url)
        assert size is None
        assert hosts == download.YTDLP_HOSTS
        assert dest.parent.stat().st_mode & 0o777 == 0o700
        base = download.YTDLP_RELEASES + f"download/{self.tag}/"
        asset = download.ytdlp_asset_name()
        if url == base + "SHA2-256SUMS":
            assert sha256 is None and max_bytes == download.SUMS_MAX_BYTES
            digest = hashlib.sha256(self.checksum_data if self.checksum_data is not None else self.data).hexdigest()
            data = f"{digest} *{asset}\n".encode()
        else:
            assert url == base + asset
            assert max_bytes == download.YTDLP_MAX_BYTES
            data = self.data
            if hashlib.sha256(data).hexdigest() != sha256:
                raise download.fetch.ToolInstallError("TOOL_CHECKSUM_MISMATCH", "the download does not match its published checksum")
        dest.write_bytes(data)
        return len(data)


@pytest.fixture
def setup(tmp_path, monkeypatch):
    private_temp = tmp_path / "incoming"
    private_temp.mkdir(mode=0o700)
    release = OfficialRelease()
    monkeypatch.setattr(download.fetch, "open_watched", release.head)
    monkeypatch.setattr(download.fetch, "download", release.fetch)

    def unexpected(*args, **kwargs):
        pytest.fail("external yt-dlp ran a program or used legacy resolution")

    monkeypatch.setattr(download, "tool_version", unexpected)
    monkeypatch.setattr(download, "resolve_ytdlp", unexpected)
    return ToolReceipts(tmp_path / "receipts"), Artifacts(), release, private_temp


def install(vault, storage, private_temp, cancelled=lambda: False):
    return install_external_ytdlp(storage, vault, private_temp, lambda _size: None, cancelled)


def test_official_checksum_and_platform_asset_share_one_tag_and_stage_offline(setup):
    vault, storage, release, private_temp = setup
    with pytest.raises(ReceiptError), stage_external_ytdlp(storage, vault):
        pytest.fail("missing receipt yielded a binary")
    assert not release.calls
    assert install(vault, storage, private_temp) == release.tag
    base = download.YTDLP_RELEASES
    assert release.calls == [
        base + "latest/download/SHA2-256SUMS",
        base + f"download/{release.tag}/SHA2-256SUMS",
        base + f"download/{release.tag}/{download.ytdlp_asset_name()}",
    ]
    release.calls.clear()
    with stage_external_ytdlp(storage, vault) as (path, tag):
        assert path.is_absolute()
        assert path.read_bytes() == release.data
        assert stat.S_IMODE(path.stat().st_mode) == 0o700
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
        assert tag == release.tag
    assert not path.exists() and not list(private_temp.iterdir())
    assert not release.calls


def test_cancel_after_anchored_store_cannot_activate_update(setup):
    vault, storage, release, private_temp = setup
    first = install(vault, storage, private_temp)
    release.tag = "2026.12.11"
    release.data = b"second program"
    cancelled = False

    def stop():
        nonlocal cancelled
        cancelled = True

    storage.after_store = stop
    with pytest.raises(JobCancelled):
        install(vault, storage, private_temp, lambda: cancelled)
    assert not list(private_temp.iterdir())
    with stage_external_ytdlp(storage, vault) as (path, tag):
        assert tag == first
        assert path.read_bytes() == b"official program"


def test_cancelled_before_release_lookup_uses_no_network(setup):
    vault, storage, release, private_temp = setup
    with pytest.raises(JobCancelled):
        install(vault, storage, private_temp, lambda: True)
    assert not release.calls
    assert not storage.files


def test_store_unavailable_before_release_lookup_has_no_network_or_fallback(setup, monkeypatch):
    vault, storage, release, private_temp = setup

    def absent():
        raise OSError("drive is unavailable")

    monkeypatch.setattr(storage, "volume_space", absent)
    with pytest.raises(OSError, match="drive is unavailable"):
        install(vault, storage, private_temp)
    assert not release.calls
    assert not storage.files
    assert not vault.directory.exists()


def test_checksum_failure_keeps_existing_receipt_and_private_binary(setup):
    vault, storage, release, private_temp = setup
    first = install(vault, storage, private_temp)
    release.tag = "2026.12.11"
    release.data = b"updated program"
    release.checksum_data = b"wrong program"
    with pytest.raises(download.ToolError, match="published checksum"):
        install(vault, storage, private_temp)
    assert len(storage.files) == 1
    assert not list(private_temp.iterdir())
    with stage_external_ytdlp(storage, vault) as (path, tag):
        assert tag == first
        assert path.read_bytes() == b"official program"


def test_tampered_external_blob_cannot_be_staged(setup):
    vault, storage, release, private_temp = setup
    install(vault, storage, private_temp)
    (name,) = storage.files
    storage.files[name] = b"X" * len(release.data)
    release.calls.clear()
    with pytest.raises(ReceiptError, match="digest"), stage_external_ytdlp(storage, vault):
        pytest.fail("tampered binary was exposed")
    assert not list(vault.directory.glob(".stage-*"))
    assert not release.calls


def test_replacement_between_receipt_reads_cannot_pair_new_bytes_with_old_tag(setup, monkeypatch):
    vault, storage, release, private_temp = setup
    install(vault, storage, private_temp)
    pins = vault.pins

    def replace_after_read(component, store):
        old = pins(component, store)
        release.tag = "2026.12.11"
        release.data = b"new program"
        install(vault, storage, private_temp)
        storage.opened.clear()
        return old

    monkeypatch.setattr(vault, "pins", replace_after_read)
    with pytest.raises(ReceiptError, match="expected pins"), stage_external_ytdlp(storage, vault):
        pytest.fail("new bytes were exposed under the previous release tag")
    assert not storage.opened


def test_existing_local_install_keeps_its_version_check(setup, monkeypatch):
    _, _, release, private_temp = setup
    destination = private_temp / "local-yt-dlp"
    checked = []

    def version(argv):
        (executable,) = argv
        checked.append(executable)
        return release.tag

    monkeypatch.setattr(download, "tools_dir", lambda: private_temp)
    monkeypatch.setattr(download, "tool_version", version)
    download._download_ytdlp(destination)
    assert len(checked) == 1
    assert destination.read_bytes() == release.data
    assert stat.S_IMODE(destination.stat().st_mode) == 0o755


@pytest.mark.parametrize("name", ["unrelated-2026.12.10", f"{download.ytdlp_asset_name()}-nightly"])
def test_invalid_private_receipt_asset_or_release_rejected_before_external_reads(setup, name):
    vault, storage, release, _ = setup
    data = b"binary"
    pin = ArtifactPin(name, len(data), hashlib.sha256(data).hexdigest())
    vault.install("yt-dlp", storage, {pin: io.BytesIO(data)})
    storage.opened.clear()
    with pytest.raises(ReceiptError, match="Invalid yt-dlp release receipt"), stage_external_ytdlp(storage, vault):
        pytest.fail("unapproved platform asset or release was exposed")
    assert not storage.opened
    assert not release.calls
