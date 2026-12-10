"""Serve external model preparation to the authenticated desktop service."""
from __future__ import annotations

import re

from . import download_config
from .download_storage import open_storage
from .external_model_receipts import ModelReceipts
from .external_tool_receipts import ReceiptError
from .jobs import Job, JobContext
from .model_prepare import prepare_model
from .model_stage import _unavailable, open_job_stage
from .toolpins import MODEL_PINS

JOB_TYPE = "model.prepare"
_JOB_NAME = re.compile(r"[0-9a-f]{32}")


def parse_request(body: object) -> tuple[str, str]:
    if isinstance(body, dict) and body.keys() == {"model", "job"}:
        model, name = body["model"], body["job"]
        if isinstance(model, str) and model in MODEL_PINS and isinstance(name, str) and _JOB_NAME.fullmatch(name):
            return model, name
    raise ValueError("invalid model preparation request")


def run(job: Job, ctx: JobContext) -> dict:
    model, name = job.params["model"], job.params["job"]
    ctx.check_cancelled()
    choice = download_config.current()
    if choice.mode != "external" or choice.location is None or choice.receipt_root is None:
        raise _unavailable(model)
    # The private receipt root was derived from the shell's AO_CONFIG_DIR at startup.
    # Only borrow the existing job directory; the desktop service owns its lifetime.
    local_root = choice.receipt_root.parent / "external-model-jobs"
    try:
        with open_job_stage(local_root, name) as stage, open_storage(choice.location, "models") as storage:
            receipt = ModelReceipts(choice.receipt_root).read(model, storage)
            prepare_model(model, receipt, storage, stage, cancelled=lambda: ctx.cancelled)
    except (OSError, ReceiptError):
        raise _unavailable(model) from None
    return {}
