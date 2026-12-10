"""Private receipts for complete external model snapshots."""
from __future__ import annotations

from collections.abc import Callable, Mapping
from pathlib import Path
from types import MappingProxyType
from typing import TYPE_CHECKING, BinaryIO

from .external_tool_receipts import ArtifactPin, ArtifactStore, ReceiptError, ToolReceipts
from .toolpins import MODEL_PINS

if TYPE_CHECKING:
    from .model_stage import ModelReceipt


def _snapshot(model: str) -> tuple[str, str, tuple[ArtifactPin, ...]]:
    pin = MODEL_PINS.get(model)
    if pin is None:
        raise ReceiptError("Invalid trusted artifact pin.")
    revision, files = pin
    # The component owns every generation across revisions. The pin names bind
    # the active artifacts to the exact revision, even if its bytes did not change.
    pins = tuple(ArtifactPin(f"{revision}-{name}", size, sha256) for name, sha256, size in files)
    return f"model-{model}", revision, pins


class ModelReceipts:
    """Read and write per-model receipts under trusted local app settings."""

    def __init__(self, directory: Path) -> None:
        self._receipts = ToolReceipts(directory, role="models")

    def install(self, model: str, store: ArtifactStore, inputs: Mapping[str, BinaryIO], *,
                check_cancelled: Callable[[], None] | None = None) -> None:
        """Publish only after all built-in pinned files have been stored and verified."""
        component, revision, pins = _snapshot(model)
        by_name = {pin.name.removeprefix(f"{revision}-"): pin for pin in pins}
        inputs = dict(inputs)
        if inputs.keys() != by_name.keys():
            raise ReceiptError("Tool receipt does not match the expected pins.")
        self._receipts.install(component, store, {pin: inputs[name] for name, pin in by_name.items()}, check_cancelled=check_cancelled)

    def current_is_healthy(self, model: str, store: ArtifactStore, check_cancelled: Callable[[], None]) -> bool:
        component, _, pins = _snapshot(model)
        return self._receipts.current_is_healthy(component, store, pins, check_cancelled)

    def remove(self, model: str, store: ArtifactStore, check_cancelled: Callable[[], None]) -> bool:
        component, _, _ = _snapshot(model)
        return self._receipts.remove(component, store, check_cancelled)

    def read(self, model: str, store: ArtifactStore) -> ModelReceipt:
        """Return the latest complete receipt. The job must still verify the external bytes."""
        from .model_stage import ModelReceipt

        component, revision, pins = _snapshot(model)
        binding, generations = self._receipts.pinned_generations(component, store, expected_pins=pins)
        files = {name.removeprefix(f"{revision}-"): generation for name, generation in generations.items()}
        return ModelReceipt(binding, revision, MappingProxyType(files))
