"""App-private receipts for external download artifacts.

The caller supplies pins from the built-in release list or an authenticated
upstream release lookup. The external store supplies bytes and opaque names only.
This layer stages inert files; it never unpacks or executes them.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import tempfile
import time
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import AbstractContextManager, contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import BinaryIO, Literal, Protocol

_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*")
_SHA256 = re.compile(r"[a-f0-9]{64}")
_GENERATION = re.compile(r"\.ao-artifact-[a-f0-9]{32}")
_CHUNK = 1024 * 1024


class ReceiptError(ValueError):
    """An artifact cannot be admitted from this location."""


class ReceiptMissingError(ReceiptError):
    """No private receipt exists for this tool."""


class ArtifactIntegrityError(ReceiptError):
    """External artifact bytes differ from their trusted pin."""


class ReceiptDurabilityError(OSError):
    """Publication completed, but the directory sync could not confirm durability."""


class ArtifactStore(Protocol):
    @property
    def binding_id(self) -> str: ...

    @property
    def component(self) -> str: ...

    def store(self, source: BinaryIO, *, size: int, sha256: str) -> str: ...

    def open_file(self, generation: str) -> AbstractContextManager[BinaryIO]: ...


@dataclass(frozen=True)
class ArtifactPin:
    name: str
    size: int
    sha256: str

    def __post_init__(self) -> None:
        if (not isinstance(self.name, str) or not _NAME.fullmatch(self.name)
                or type(self.size) is not int or self.size < 0
                or not isinstance(self.sha256, str) or not _SHA256.fullmatch(self.sha256)):
            raise ReceiptError("Invalid trusted artifact pin.")


@dataclass(frozen=True)
class _Artifact:
    pin: ArtifactPin
    generation: str

    def __post_init__(self) -> None:
        if not isinstance(self.generation, str) or not _GENERATION.fullmatch(self.generation):
            raise ReceiptError("Invalid artifact generation.")


@dataclass(frozen=True)
class _Receipt:
    active: tuple[_Artifact, ...]
    retired: tuple[_Artifact, ...]


class _CancellableReader:
    def __init__(self, source: BinaryIO, check: Callable[[], None]):
        self.source = source
        self.check = check

    def read(self, size: int = -1) -> bytes:
        self.check()
        return self.source.read(size)


def _verified_copy(source: BinaryIO, pin: ArtifactPin, target: BinaryIO | None = None) -> None:
    digest = hashlib.sha256()
    remaining = pin.size
    while remaining:
        data = source.read(min(_CHUNK, remaining))
        if not data or len(data) > remaining:
            raise ArtifactIntegrityError("External artifact size differs from its trusted pin.")
        digest.update(data)
        if target is not None:
            target.write(data)
        remaining -= len(data)
    if source.read(1):
        raise ArtifactIntegrityError("External artifact size differs from its trusted pin.")
    if digest.hexdigest() != pin.sha256:
        raise ArtifactIntegrityError("External artifact digest differs from its trusted pin.")


class ToolReceipts:
    """Receipts and temporary copies under a local, app-private directory.

    The caller supplies this directory under its trusted local app settings.
    The verified storage handle supplies the enrolled root's binding. Old
    external generations remain available to readers that captured a receipt.
    """

    def __init__(self, directory: Path, *, role: Literal["tools", "models"] = "tools") -> None:
        if role not in ("tools", "models"):
            raise ReceiptError("Invalid tool receipt binding.")
        self.directory = directory
        self._role = role

    def _check_directory(self, parent: int | None = None) -> None:
        if parent is None:
            info = self.directory.lstat()
        else:
            info = os.stat(self.directory.name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ReceiptError("Tool receipts require a private local directory.")

    def prepare_directory(self) -> None:
        parent = os.open(self.directory.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            try:
                os.mkdir(self.directory.name, mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
            self._check_directory(parent)
            # Another creator may have stopped before syncing the new directory entry.
            os.fsync(parent)
        finally:
            os.close(parent)

    def _binding(self, store: ArtifactStore, component: str) -> tuple[str, Path]:
        if store.component != self._role:
            raise ReceiptError(f"Tool receipts require a verified {self._role} directory.")
        location = store.binding_id
        if (not isinstance(location, str) or not _SHA256.fullmatch(location)
                or not isinstance(component, str) or not _NAME.fullmatch(component)
                or component.casefold().startswith("model-") != (self._role == "models")):
            raise ReceiptError("Invalid tool receipt binding.")
        key = hashlib.sha256(f"{location}\0{component}".encode()).hexdigest()
        # Retain existing tool paths. Models use a separate filename namespace.
        filename = f"models-{key}.json" if self._role == "models" else f"{key}.json"
        return location, self.directory / filename

    @contextmanager
    def _writer(self, path: Path, check_cancelled: Callable[[], None] | None = None) -> Iterator[None]:
        import fcntl

        flags = os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW
        fd = os.open(path.with_suffix(".lock"), flags, 0o600)
        try:
            if check_cancelled is None:
                fcntl.flock(fd, fcntl.LOCK_EX)
            else:
                while True:
                    check_cancelled()
                    try:
                        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        break
                    except BlockingIOError:
                        time.sleep(0.05)
            yield
        finally:
            os.close(fd)

    def _publish(self, path: Path, record: dict) -> None:
        fd, temporary = tempfile.mkstemp(prefix=".receipt-", dir=self.directory)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                json.dump(record, file)
                file.flush()
                os.fsync(file.fileno())
            directory = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.replace(temporary, path)
                try:
                    os.fsync(directory)
                except OSError as exc:
                    raise ReceiptDurabilityError("The verified receipt was published but could not be synced.") from exc
            finally:
                os.close(directory)
        finally:
            Path(temporary).unlink(missing_ok=True)

    def install(self, component: str, store: ArtifactStore, inputs: Mapping[ArtifactPin, BinaryIO], *,
                check_cancelled: Callable[[], None] | None = None) -> None:
        """Publish one receipt after all new generations have verified."""
        location, path = self._binding(store, component)
        inputs = dict(inputs)
        if not inputs or len({pin.name.casefold() for pin in inputs}) != len(inputs):
            raise ReceiptError("Tool receipts require distinct artifact names.")
        self.prepare_directory()
        with self._writer(path, check_cancelled):
            receipt = self._read_if_present(path, location, component)
            previous = receipt.retired + receipt.active if receipt else ()
            known = {item.generation for item in previous}
            artifacts = []
            for pin, source in inputs.items():
                if check_cancelled is not None:
                    source = _CancellableReader(source, check_cancelled)
                generation = store.store(source, size=pin.size, sha256=pin.sha256)
                artifact = _Artifact(pin, generation)
                if generation in known:
                    raise ReceiptError("Duplicate artifact generation.")
                known.add(generation)
                with store.open_file(generation) as candidate:
                    if check_cancelled is not None:
                        candidate = _CancellableReader(candidate, check_cancelled)
                    _verified_copy(candidate, pin)
                artifacts.append(asdict(artifact))
            record = {"schema": 1, "location": location, "component": component, "artifacts": artifacts}
            if previous:
                record["retired"] = [asdict(item) for item in previous]
            if self._role == "models":
                record["role"] = self._role
            if check_cancelled is not None:
                check_cancelled()
            self._publish(path, record)

    def remove(self, component: str, store, check_cancelled: Callable[[], None]) -> bool:
        """Keep the receipt until all its verified generations have been removed."""
        location, path = self._binding(store, component)
        self.prepare_directory()
        with self._writer(path, check_cancelled):
            receipt = self._read_if_present(path, location, component)
            if receipt is None:
                return False
            for artifacts, retired in ((receipt.retired, True), (receipt.active, False)):
                for artifact in artifacts:
                    check_cancelled()
                    try:
                        with store.removing(artifact.generation) as source:
                            if source is not None:
                                _verified_copy(_CancellableReader(source, check_cancelled), artifact.pin)
                                check_cancelled()
                    except ArtifactIntegrityError:
                        # A repaired generation can have been replaced with unrelated bytes.
                        if not retired:
                            raise
            directory = os.open(self.directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.unlink(path.name, dir_fd=directory)
                os.fsync(directory)
            finally:
                os.close(directory)
            return True

    def _read_if_present(self, path: Path, location: str, component: str) -> _Receipt | None:
        try:
            return self._read(path, location, component)
        except ReceiptMissingError:
            return None

    def _read(self, path: Path, location: str, component: str) -> _Receipt:
        try:
            self._check_directory()
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, encoding="utf-8") as file:
                info = os.fstat(file.fileno())
                if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                        or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600):
                    raise ReceiptError("Tool receipt is not a private file.")
                record = json.load(file)
            if (type(record["schema"]) is not int or record["schema"] != 1 or record["location"] != location or record["component"] != component
                    or record.get("role", "tools") != self._role):
                raise ReceiptError("Tool receipt does not match this location and component.")
            artifacts = tuple(_Artifact(ArtifactPin(**item["pin"]), item["generation"]) for item in record["artifacts"])
            if not artifacts or len({item.pin.name.casefold() for item in artifacts}) != len(artifacts):
                raise ReceiptError("Tool receipt contains no artifacts or duplicate names.")
            retired = record.get("retired", [])
            if not isinstance(retired, list):
                raise ReceiptError("Invalid retired artifacts.")
            retired = tuple(_Artifact(ArtifactPin(**item["pin"]), item["generation"]) for item in retired)
            if len({item.generation for item in retired + artifacts}) != len(retired) + len(artifacts):
                raise ReceiptError("Duplicate artifact generation.")
            return _Receipt(artifacts, retired)
        except ReceiptError:
            raise
        except FileNotFoundError as exc:
            try:
                parent = self.directory.parent.lstat()
            except OSError as parent_error:
                raise ReceiptError("No readable trusted receipt exists for this tool.") from parent_error
            if not stat.S_ISDIR(parent.st_mode):
                raise ReceiptError("Tool receipts require a private local directory.") from exc
            raise ReceiptMissingError("No readable trusted receipt exists for this tool.") from exc
        except (OSError, KeyError, TypeError, ValueError) as exc:
            raise ReceiptError("No readable trusted receipt exists for this tool.") from exc

    def _pinned_artifacts(
        self, component: str, store: ArtifactStore, expected_pins: Iterable[ArtifactPin] | None,
    ) -> tuple[str, tuple[_Artifact, ...]]:
        location, path = self._binding(store, component)
        artifacts = self._read(path, location, component).active
        if expected_pins is not None and set(expected_pins) != {item.pin for item in artifacts}:
            raise ReceiptError("Tool receipt does not match the expected pins.")
        return location, artifacts

    def pinned_generations(
        self, component: str, store: ArtifactStore, *, expected_pins: Iterable[ArtifactPin],
    ) -> tuple[str, dict[str, str]]:
        """Read opaque generation names from a single matching private receipt."""
        location, artifacts = self._pinned_artifacts(component, store, expected_pins)
        return location, {item.pin.name: item.generation for item in artifacts}

    def pins(self, component: str, store: ArtifactStore) -> tuple[ArtifactPin, ...]:
        """Read private receipt metadata without opening any external artifacts."""
        _, artifacts = self._pinned_artifacts(component, store, None)
        return tuple(item.pin for item in artifacts)

    def current_is_healthy(
        self, component: str, store: ArtifactStore, expected_pins: Iterable[ArtifactPin],
        check_cancelled: Callable[[], None],
    ) -> bool:
        """Authorize a download only for a missing, superseded, or damaged installation."""
        location, path = self._binding(store, component)
        receipt = self._read_if_present(path, location, component)
        if receipt is None or set(expected_pins) != {item.pin for item in receipt.active}:
            return False
        healthy = True
        for item in receipt.active:
            check_cancelled()
            try:
                with store.open_file(item.generation) as source:
                    _verified_copy(_CancellableReader(source, check_cancelled), item.pin)
            except (FileNotFoundError, ArtifactIntegrityError):
                healthy = False
        check_cancelled()
        return healthy

    def verify(
        self, component: str, store: ArtifactStore, *, expected_pins: Iterable[ArtifactPin],
        check_cancelled: Callable[[], None],
    ) -> None:
        """Check the current receipt's bytes without staging or updating it."""
        location, path = self._binding(store, component)
        artifacts = self._read(path, location, component).active
        if set(expected_pins) != {item.pin for item in artifacts}:
            raise ReceiptError("Tool receipt does not match the expected pins.")
        for item in artifacts:
            check_cancelled()
            with store.open_file(item.generation) as source:
                _verified_copy(_CancellableReader(source, check_cancelled), item.pin)
        check_cancelled()

    @contextmanager
    def stage(
        self, component: str, store: ArtifactStore, *, expected_pins: Iterable[ArtifactPin] | None = None,
    ) -> Iterator[Path]:
        """Yield a private directory only after every byte matches the receipt."""
        _, artifacts = self._pinned_artifacts(component, store, expected_pins)
        with tempfile.TemporaryDirectory(prefix=".stage-", dir=self.directory) as stage:
            directory = Path(stage)
            for item in artifacts:
                with store.open_file(item.generation) as source:
                    fd = os.open(directory / item.pin.name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    with os.fdopen(fd, "wb") as target:
                        _verified_copy(source, item.pin, target)
            yield directory
