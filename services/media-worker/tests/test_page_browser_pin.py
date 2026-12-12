"""Only tiny synthetic archives from the loopback server. Never run a downloaded browser."""
import errno
import json
import signal
import stat
import subprocess
from dataclasses import replace
from pathlib import Path

import pytest
from test_tools import files, sha, staging_left, zip_bytes  # noqa: F401

from ao_worker import fetch, toolpins, tools

VERSION = "158.0.8127.107"
PREFIX = "chrome-headless-shell-linux64/"
EXE = PREFIX + "chrome-headless-shell"
PAYLOAD = {
    EXE: b"stand-in",
    PREFIX + "libEGL.so": b"EGL",
    PREFIX + "libGLESv2.so": b"GLES",
    PREFIX + "libvk_swiftshader.so": b"SwiftShader",
    PREFIX + "libvulkan.so.1": b"Vulkan",
    PREFIX + "locales/en.pak": b"data",
}


@pytest.mark.parametrize("platform, folder, size, digest, libs", [
    ("macos-arm64", "mac-arm64", 105_065_585, "9ab7c86e4bee7ad5d0d6ae4eb7f23ebf82392cb404ed1e92664095bd152265e7",
     ["libEGL.dylib", "libGLESv2.dylib", "libvk_swiftshader.dylib", "libvulkan.dylib"]),
    ("linux-x64", "linux64", 132_004_236, "a471489f6d63a8bf235009d2a74f4465e9adff3c79eb8620602775a284b999af",
     ["libEGL.so", "libGLESv2.so", "libvk_swiftshader.so", "libvulkan.so.1"]),
])
def test_browser_pin(platform, folder, size, digest, libs):
    c = toolpins.COMPONENTS["page-browser"]
    assert c.version == VERSION and c.hosts == ("storage.googleapis.com",)
    assert c.name == toolpins.TOOLS["page-browser"].name == "Browser for saving web pages"
    assert c.downloads["macos-x64"] == toolpins.Unavailable(
        "The downloaded browser is not made for this kind of Mac, so it could not start."
    )
    d, = c.downloads[platform]
    assert d.url == f"https://storage.googleapis.com/chrome-for-testing-public/{VERSION}/{folder}/chrome-headless-shell-{folder}.zip"
    assert (d.size, d.sha256, d.extract_all_under) == (size, digest, "browser")
    assert d.executables == tuple(f"browser/chrome-headless-shell-{folder}/{name}" for name in ["chrome-headless-shell", *libs])


def local_browser(files, monkeypatch, links=None):
    monkeypatch.setattr(tools, "platform_key", lambda: "linux-x64")
    monkeypatch.delenv("AO_PAGE_BROWSER_BIN", raising=False)
    c = toolpins.COMPONENTS["page-browser"]
    data = zip_bytes(PAYLOAD, modes={PREFIX + "locales/en.pak": 0o100755}, links=links)
    d = replace(c.downloads["linux-x64"][0], url=files.add("/browser.zip", data), size=len(data), sha256=sha(data))
    return replace(c, hosts=("127.0.0.1",), downloads={"linux-x64": (d,)})


def install(c):
    tools.install_component(c, tools.Progress(None, 1), lambda: False)


def test_install_manifest_permissions_and_offline_status(files, worker_env, monkeypatch):
    c = local_browser(files, monkeypatch)
    calls = []

    def version(argv, **kwargs):
        calls.append(argv)
        assert argv[0].endswith("/files/browser/" + EXE) and argv[1:] == ["--version"]
        return subprocess.CompletedProcess(argv, 0, f"log 1.2.3.4\nGoogle Chrome for Testing {VERSION}\n", "")

    monkeypatch.setattr(subprocess, "run", version)
    install(c)
    folder = worker_env["tools"] / "page-browser"
    assert json.loads((folder / "files.json").read_text()) == {
        "browser/" + name: {"size": len(data), "sha256": sha(data)} for name, data in PAYLOAD.items()
    }
    for name in PAYLOAD:
        assert stat.S_IMODE((folder / "browser" / name).stat().st_mode) == (0o644 if name.endswith(".pak") else 0o755)
    marker = folder / tools.MARKER
    assert json.loads(marker.read_text()) == {"component": c.id, "version": VERSION}
    assert tools.component_status(c) == tools.Status(True, True, "managed", VERSION)
    marker.write_text(json.dumps({"component": c.id, "version": "1.2.3.4"}))
    assert tools.component_status(c).outdated
    (folder / "files.json").unlink()
    assert not tools.component_status(c).usable
    assert len(calls) == 1


def test_archive_link_is_refused(files, worker_env, monkeypatch):
    c = local_browser(files, monkeypatch, {PREFIX + "link": "../outside"})
    with pytest.raises(fetch.ToolInstallError) as failure:
        install(c)
    assert failure.value.code == "TOOL_ARCHIVE_UNSAFE"
    assert not list(worker_env["tools"].iterdir())


@pytest.mark.parametrize("result, code", [
    (-signal.SIGKILL, "BROWSER_KILLED"), (86, "BROWSER_WRONG_ARCH"), (errno.ENOEXEC, "BROWSER_WRONG_ARCH"),
    (errno.EACCES, "BROWSER_NOT_EXECUTABLE"), ("quarantine", "BROWSER_QUARANTINED"), ("wrong-version", "TOOL_UNUSABLE"),
])
def test_failed_self_check_preserves_old_install(files, worker_env, monkeypatch, result, code):
    c = local_browser(files, monkeypatch)
    root = worker_env["tools"]
    old = root / c.folder
    old.mkdir()
    (old / tools.MARKER).write_text(json.dumps({"component": c.id, "version": "1.2.3.4"}))
    (old / "previous").write_bytes(b"still here")

    def fail(argv, **kwargs):
        assert result != "quarantine"
        if isinstance(result, int) and result > 0:
            raise OSError(result, "cannot start")
        return subprocess.CompletedProcess(argv, 0 if result == "wrong-version" else result, "Chrome 1.2.3.4", "")

    monkeypatch.setattr(subprocess, "run", fail)
    monkeypatch.setattr(tools, "_is_quarantined", lambda p: result == "quarantine" and Path(p).name == "chrome-headless-shell")
    with pytest.raises(fetch.ToolInstallError) as failure:
        install(c)
    assert failure.value.code == code
    assert not staging_left(root)
    assert (old / "previous").read_bytes() == b"still here"


def test_no_group_writable_folders_or_linked_marker(files, worker_env, monkeypatch):
    c = local_browser(files, monkeypatch)
    monkeypatch.setattr(subprocess, "run", lambda argv, **kwargs: subprocess.CompletedProcess(argv, 0, VERSION, ""))
    # Simulate a group-friendly umask on the unpacked folder without changing the process umask.
    extract = tools.unpack.extract_zip

    def unpack(archive, dest, **kwargs):
        paths = extract(archive, dest, **kwargs)
        (dest / "browser").chmod(0o775)
        return paths

    monkeypatch.setattr(tools.unpack, "extract_zip", unpack)
    install(c)
    folder = worker_env["tools"] / c.folder
    assert all(not p.stat().st_mode & 0o022 for p in folder.rglob("*"))
    marker = folder / tools.MARKER
    for path in (folder, marker, folder / "files.json", folder / "browser"):
        mode = stat.S_IMODE(path.stat().st_mode)
        path.chmod(mode | 0o020)
        assert not tools.component_status(c).usable
        path.chmod(mode)
    marker.rename(folder / "other")
    marker.symlink_to("other")
    assert not tools.component_status(c).usable


@pytest.mark.parametrize("fault", ["root-link", "ancestor-link", "target-link", "writable-root",
                                   "writable-target", "unmarked", "wrong-marker", "linked-marker"])
def test_refuse_unsafe_destination_before_install_or_remove(tmp_path, monkeypatch, fault):
    c = toolpins.COMPONENTS["page-browser"]
    monkeypatch.setattr(tools, "platform_key", lambda: "linux-x64")
    root = tmp_path / "parent" / "tools"
    folder = root / c.folder
    folder.mkdir(parents=True)
    root.chmod(0o755)
    note = folder / "note"
    note.write_bytes(b"preserve")
    marker = folder / tools.MARKER
    if fault != "unmarked":
        component = "other" if fault == "wrong-marker" else c.id
        marker.write_text(json.dumps({"component": component, "version": VERSION}))
    if fault.endswith("link") or fault == "linked-marker":
        link = {"root-link": root, "ancestor-link": root.parent, "target-link": folder, "linked-marker": marker}[fault]
        link.rename(tmp_path / "outside")
        link.symlink_to(tmp_path / "outside")
    elif fault.startswith("writable"):
        (root if fault == "writable-root" else folder).chmod(0o775)
    mode = root.stat().st_mode
    monkeypatch.setenv("AO_TOOLS_DIR", str(root))
    monkeypatch.setattr(fetch, "download", lambda *a, **kw: pytest.fail("download attempted"))
    with pytest.raises(fetch.ToolInstallError):
        install(c)
    assert root.stat().st_mode == mode
    assert not tools.remove_component(c)
    assert note.read_bytes() == b"preserve"


def test_update_and_remove_owned_browser(files, worker_env, monkeypatch):
    c = local_browser(files, monkeypatch)
    monkeypatch.setattr(subprocess, "run", lambda argv, **kw: subprocess.CompletedProcess(argv, 0, VERSION, ""))
    install(c)
    folder = worker_env["tools"] / c.folder
    (folder / tools.MARKER).write_text(json.dumps({"component": c.id, "version": "1.2.3.4"}))
    install(c)
    assert tools.component_status(c).usable
    assert tools.remove_component(c) and not folder.exists()
    assert not tools.remove_component(c)


def test_override_requires_safe_absolute_executable(tmp_path, monkeypatch):
    c = toolpins.COMPONENTS["page-browser"]
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("AO_TOOLS_DIR", str(tmp_path / "tools"))
    exe = tmp_path / "exe"
    exe.write_bytes(b"stand-in")
    exe.chmod(0o755)
    link = tmp_path / "link"
    link.symlink_to(exe)
    for path in (exe.name, str(link), str(tmp_path), str(tmp_path) + "/./exe"):
        monkeypatch.setenv("AO_PAGE_BROWSER_BIN", path)
        assert not tools.component_status(c).usable
    monkeypatch.setenv("AO_PAGE_BROWSER_BIN", str(exe))
    assert tools.component_status(c).usable
    exe.chmod(0o775)
    assert not tools.component_status(c).usable
    exe.chmod(0o644)
    assert not tools.component_status(c).usable
