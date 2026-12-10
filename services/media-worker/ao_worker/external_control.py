"""Explicit Optional tools mutations on the selected drive."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from collections.abc import Callable
from pathlib import Path

from . import fetch, toolpins, tools
from .download_config import DownloadConfig
from .download_storage import ArtifactDirectory, check_private_volume, open_storage
from .external_model_receipts import ModelReceipts
from .external_tool_install import download_inputs, install_static, static_plan
from .external_tool_receipts import ArtifactPin, ReceiptError, ToolReceipts
from .jobs import JobContext, JobError

_UNAVAILABLE = "The download folder is unavailable. Reconnect the drive or choose another folder."


@contextmanager
def _selected(config: DownloadConfig, role: str):
    if config.mode != "external" or config.location is None or config.receipt_root is None:
        raise JobError("TOOL_UNAVAILABLE", _UNAVAILABLE)
    with ExitStack() as stack:
        try:
            store = stack.enter_context(open_storage(config.location, role))
            store.volume_space()
            try:
                check_private_volume(config.receipt_root)
            except FileNotFoundError:
                # Before first install, the receipt directory will be created on its parent's volume.
                check_private_volume(config.receipt_root.parent)
        except (ValueError, OSError) as error:
            raise JobError("TOOL_UNAVAILABLE", _UNAVAILABLE) from error
        try:
            yield store
        except OSError as error:
            raise fetch._write_error(error) from error
        except ReceiptError as error:
            raise JobError("TOOL_CHECKSUM_MISMATCH", "the download does not match its published checksum, so it was not used") from error


def _install_model(component: toolpins.Component, store: ArtifactDirectory, receipts: ModelReceipts,
                   temporary: Path, progress: tools.Progress, cancelled: Callable[[], bool]) -> None:
    model = component.id.removeprefix("model-")
    revision, files = toolpins.MODEL_PINS[model]
    downloads = tools.downloads_for(component)
    plan = []
    for download, (name, digest, size) in zip(downloads, files, strict=True):
        if (download.save_as, download.sha256, download.size) != (f"snapshots/{revision}/{name}", digest, size):
            raise ReceiptError("Invalid trusted artifact pin.")
        plan.append((download, ArtifactPin(name, size, digest)))
    with download_inputs(component, tuple(plan), store, temporary, progress, cancelled) as (inputs, check):
        receipts.install(model, store, {pin.name: source for pin, source in inputs.items()}, check_cancelled=check)


def _yt_install(store, receipts, private_temp, progress, cancelled):
    from .external_ytdlp import install_external_ytdlp
    return install_external_ytdlp(store, receipts, private_temp, progress.add, cancelled)


def run_external(config: DownloadConfig, tool: toolpins.Tool, components: list[toolpins.Component],
                 action: str, ctx: JobContext) -> dict:
    role = components[0].root
    if any(c.root != role for c in components):
        raise ValueError("tool combines different storage roles")
    with _selected(config, role) as store:
        receipts = ToolReceipts(config.receipt_root)
        models = ModelReceipts(config.receipt_root)
        if action == "remove":
            removed = []
            for component in components:
                ctx.check_cancelled()
                if component.kind == "model":
                    changed = models.remove(component.id.removeprefix("model-"), store, ctx.check_cancelled)
                else:
                    changed = receipts.remove(component.id, store, ctx.check_cancelled)
                if changed:
                    removed.append(component.id)
            return {"tool": tool.id, "action": action, "removed": removed}

        from .download_resolver import component_status
        todo, skipped, installed, updated = [], [], [], []
        for component in components:
            state = None
            update = False
            if component.kind == "ytdlp":
                state = component_status(component)
                update = action == "update" and state.installed
                healthy = state.installed and state.usable and not state.outdated and not update
            elif component.kind == "model":
                healthy = models.current_is_healthy(component.id.removeprefix("model-"), store, ctx.check_cancelled)
            else:
                pins = [pin for _, pin in static_plan(component)]
                healthy = receipts.current_is_healthy(component.id, store, pins, ctx.check_cancelled)
            if healthy:
                skipped.append(component.id)
                continue
            todo.append((component, state, update))

        progress = tools.Progress(ctx, sum(tools._download_size(c)[0] for c, _, _ in todo))
        if todo:
            receipts.prepare_directory()

        def cancelled() -> bool:
            return ctx.cancelled

        for component, state, update in todo:
            ctx.check_cancelled()
            if component.kind == "ytdlp":
                version = _yt_install(store, receipts, config.receipt_root, progress, cancelled)
                if update:
                    updated.append({"component": component.id, "old": state.version, "new": version, "managed": True})
                    continue
            elif component.kind == "model":
                _install_model(component, store, models, config.receipt_root, progress, cancelled)
            else:
                install_static(component, store, receipts, config.receipt_root, progress, cancelled)
            installed.append(component.id)
        return {"tool": tool.id, "action": action, "installed": installed, "updated": updated, "skipped": skipped}


def update_legacy(config: DownloadConfig) -> dict:
    """The synchronous update endpoint updates only the authenticated yt-dlp release."""
    with _selected(config, "tools") as store:
        from .download_resolver import component_status
        receipts = ToolReceipts(config.receipt_root)
        receipts.prepare_directory()
        previous = component_status(toolpins.YTDLP).version
        release = _yt_install(store, receipts, config.receipt_root, tools.Progress(None, 1), lambda: False)
        return {"ytDlp": {"old": previous, "new": release, "managed": True},
                "galleryDl": {"version": component_status(toolpins.GALLERYDL).version, "pinned": True}}
