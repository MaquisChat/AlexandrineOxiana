"""Descriptor-relative access to a previously selected optional-download location."""
from __future__ import annotations

import ctypes
import errno
import hashlib
import os
import re
import secrets
import stat
import struct
import sys
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from typing import BinaryIO, Iterator


@dataclass(frozen=True)
class DirectoryIdentity:
    inode: int
    birth_sec: int
    birth_nsec: int


@dataclass(frozen=True)
class DownloadLocation:
    folder_path: str
    volume_uuid: str
    marker: str
    folder: DirectoryIdentity
    tools: DirectoryIdentity
    models: DirectoryIdentity


def _writable_usage(fd: int) -> os.statvfs_result:
    usage = os.fstatvfs(fd)
    if usage.f_flag & os.ST_RDONLY:
        raise OSError(errno.EROFS, os.strerror(errno.EROFS))
    # Ask the filesystem about this process's write and search access, including ACLs.
    try:
        allowed = os.access(".", os.W_OK | os.X_OK, dir_fd=fd)
    except NotImplementedError as error:
        raise OSError(errno.ENOTSUP, os.strerror(errno.ENOTSUP)) from error
    if not allowed:
        raise PermissionError(errno.EACCES, os.strerror(errno.EACCES))
    return usage


def check_private_volume(directory: os.PathLike[str]) -> None:
    """Check the trusted local receipt or temporary directory before a mutation."""
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        _writable_usage(fd)
    finally:
        os.close(fd)


def _volume_uuid(fd: int) -> str:
    """Darwin sys/attr.h: five attribute sets and a length-prefixed 16-byte UUID."""
    if sys.platform != "darwin":
        raise OSError(errno.ENOTSUP, "persistent volume identity requires macOS")
    # struct attrlist: bitmapcount, reserved, common, volume, directory, file, fork.
    attrs = struct.pack("=HHIIIII", 5, 0, 0, 0x80000000 | 0x00040000, 0, 0, 0)
    result = ctypes.create_string_buffer(20)
    getter = ctypes.CDLL(None, use_errno=True).fgetattrlist
    getter.argtypes = (ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_ulong)
    getter.restype = ctypes.c_int
    if getter(fd, attrs, result, len(result), 0) == -1:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    length, uuid = struct.unpack("=I16s", result.raw)
    if length != len(result) or not any(uuid):
        raise OSError(errno.ENOTSUP, "missing persistent volume UUID")
    return uuid.hex()


def _birth_ns(info: os.stat_result) -> int:
    try:
        return info.st_birthtime_ns
    except AttributeError:
        raise OSError(errno.ENOTSUP, "missing directory creation timestamp") from None


def _check_identity(fd: int, expected: DirectoryIdentity) -> None:
    info = os.fstat(fd)
    sec, nsec = divmod(_birth_ns(info), 1_000_000_000)
    if DirectoryIdentity(info.st_ino, sec, nsec) != expected:
        raise OSError(errno.ESTALE, "selected download directory has changed")


def _name(name: str) -> str:
    if not name or name.startswith(".") or "/" in name or "\\" in name or "\0" in name:
        raise ValueError("expected one artifact name")
    return name


def _open_dir(name: str, parent: int | None = None) -> int:
    return os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=parent)


@contextmanager
def _directory(fd: int, binding_id: str, component: str) -> Iterator[ArtifactDirectory]:
    directory = ArtifactDirectory(fd, binding_id, component)
    try:
        yield directory
    finally:
        directory._fd = None
        os.close(fd)


@contextmanager
def open_storage(location: DownloadLocation, component: str) -> Iterator[ArtifactDirectory]:
    """Open the existing selected tools or models folder. Never create a missing root."""
    if component not in ("tools", "models"):
        raise ValueError("expected tools or models")
    if not re.fullmatch("[0-9a-f]{64}", location.marker):
        raise ValueError("invalid download marker")
    parts = location.folder_path.split("/")
    if parts[0] or len(parts) < 2 or any(part in ("", ".", "..") for part in parts[1:]):
        raise ValueError("expected a canonical absolute managed folder")

    fd = _open_dir("/")
    try:
        for part in parts[1:]:
            child = _open_dir(part, fd)
            os.close(fd)
            fd = child
        if _volume_uuid(fd) != location.volume_uuid:
            raise OSError(errno.ESTALE, "selected download volume has changed")
        _check_identity(fd, location.folder)
        root_dev = os.fstat(fd).st_dev
        with _regular_file(fd, ".ao-download-location", root_dev) as marker:
            if marker.read(65) != location.marker.encode("ascii"):
                raise OSError(errno.ESTALE, "selected download marker has changed")
        with _directory(_open_dir(component, fd), location.marker, component) as directory:
            directory._check_device(root_dev)
            _check_identity(directory._descriptor(), getattr(location, component))
            yield directory
    finally:
        os.close(fd)


@contextmanager
def _regular_file(parent: int, name: str, device: int) -> Iterator[BinaryIO]:
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_dev != device or info.st_nlink != 1:
            raise OSError(errno.EINVAL, "expected a single-link regular file on the selected volume")
        with os.fdopen(fd, "rb", closefd=False) as source:
            yield source
    finally:
        os.close(fd)


class ArtifactDirectory:
    """A borrowed directory handle, valid only inside its owning context manager."""

    def __init__(self, fd: int, binding_id: str, component: str):
        self._fd: int | None = fd
        self._binding_id = binding_id
        self._component = component

    @property
    def binding_id(self) -> str:
        """The selected root marker verified when opening this handle."""
        self._descriptor()
        return self._binding_id

    @property
    def component(self) -> str:
        self._descriptor()
        return self._component

    def _descriptor(self) -> int:
        if self._fd is None:
            raise ValueError("download directory is closed")
        return self._fd

    def volume_space(self) -> tuple[int, int]:
        """Writable device and available bytes, measured on the held directory."""
        fd = self._descriptor()
        usage = _writable_usage(fd)
        return os.fstat(fd).st_dev, usage.f_bavail * usage.f_frsize

    def _check_device(self, device: int) -> None:
        if os.fstat(self._descriptor()).st_dev != device:
            raise OSError(errno.EXDEV, "download directory is on a different volume")

    @contextmanager
    def child(self, name: str, *, create: bool = False) -> Iterator[ArtifactDirectory]:
        """Open one plain subdirectory, optionally creating it inside this handle."""
        fd = self._descriptor()
        _name(name)
        if create:
            try:
                os.mkdir(name, 0o700, dir_fd=fd)
            except FileExistsError:
                pass
        with _directory(_open_dir(name, fd), self._binding_id, self._component) as child:
            child._check_device(os.fstat(fd).st_dev)
            yield child

    @contextmanager
    def open_file(self, name: str) -> Iterator[BinaryIO]:
        """Open external bytes for reading; consumers verify their pins before use."""
        fd = self._descriptor()
        if not re.fullmatch(r"\.ao-artifact-[0-9a-f]{32}", name):
            raise ValueError("invalid artifact generation name")
        with _regular_file(fd, name, os.fstat(fd).st_dev) as source:
            yield source

    @contextmanager
    def removing(self, name: str) -> Iterator[BinaryIO | None]:
        """Unlink the inspected generation on successful verification by the caller."""
        fd = self._descriptor()
        with ExitStack() as stack:
            try:
                source = stack.enter_context(self.open_file(name))
            except FileNotFoundError:
                yield None
            else:
                yield source
                entry = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if entry.st_nlink != 1 or not os.path.samestat(entry, os.fstat(source.fileno())):
                    raise OSError(errno.ESTALE, "artifact generation has changed")
                os.unlink(name, dir_fd=fd)
            os.fsync(fd)

    def store(self, source: BinaryIO, *, size: int, sha256: str) -> str:
        """Return a fresh generation name after verification. Only a private receipt activates it."""
        fd = self._descriptor()
        if size < 0 or not re.fullmatch("[0-9a-f]{64}", sha256):
            raise ValueError("invalid artifact pin")
        name = ".ao-artifact-" + secrets.token_hex(16)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        generation = os.open(name, flags, 0o600, dir_fd=fd)
        with os.fdopen(generation, "wb") as output:
            def owns_name() -> bool:
                try:
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                except FileNotFoundError:
                    return False
                return info.st_nlink == 1 and os.path.samestat(info, os.fstat(output.fileno()))

            try:
                digest = hashlib.sha256()
                count = 0
                while chunk := source.read(1024 * 1024):
                    count += len(chunk)
                    if count > size:
                        raise ValueError("artifact exceeds its pinned size")
                    digest.update(chunk)
                    output.write(chunk)
                if count != size or digest.hexdigest() != sha256:
                    raise ValueError("artifact does not match its pin")
                output.flush()
                os.fsync(output.fileno())
                os.fsync(fd)
                if not owns_name():
                    raise OSError(errno.ESTALE, "artifact generation has changed")
            except BaseException:
                # Best effort inside this held directory; leave unrecognized entries inert.
                if owns_name():
                    os.unlink(name, dir_fd=fd)
                raise
        return name
