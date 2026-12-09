"""FR-828 point 4: a transcription in a process of its own (`python -m ao_worker.one_job`, `ao-worker --one-job`).

The engine starts one such process per transcription, writes the job as ONE line on its standard input, keeps that
input open as the process's life line, and reads frames (one JSON object per line) on its standard output.
"""
from __future__ import annotations

import pytest

from ao_worker import jobs
from ao_worker.jobs import Job, JobCancelled, JobContext, JobError, JobManager

# ---------- J9: jobs.execute, the body of JobManager._run, moved unchanged ----------

RESULT = {"output": "/out", "meta": {"n": 1}}


def _raise(exc):
    def handler(job, ctx):
        raise exc
    return handler


def _returns(job, ctx):
    return RESULT


def _cancel_then(handler):
    """The job's cancel is asked for while the handler runs."""
    def wrapped(job, ctx):
        job.cancel_event.set()
        return handler(job, ctx)
    return wrapped


CASES = [
    # (name, handler, cancel_after_return, expected tuple)
    ("done", _returns, True, ("done", RESULT, None)),
    ("done after a cancel, media job", _cancel_then(_returns), True, ("cancelled", RESULT, None)),
    ("done after a cancel, tool job", _cancel_then(_returns), False, ("done", RESULT, None)),
    ("cancelled", _raise(JobCancelled()), True, ("cancelled", None, None)),
    ("job error", _raise(JobError("UNSUPPORTED_INPUT", "the input has no decodable audio")), True,
     ("failed", None, {"code": "UNSUPPORTED_INPUT", "message": "the input has no decodable audio"})),
    ("job error after a cancel", _cancel_then(_raise(JobError("X", "y"))), True, ("cancelled", None, None)),
    ("any other error", _raise(ValueError("Kumasi market words")), True,
     ("failed", None, {"code": "INTERNAL", "message": "ValueError in audio.transcribe"})),
    ("any other error after a cancel", _cancel_then(_raise(ValueError("w"))), True, ("cancelled", None, None)),
]


def _job() -> Job:
    return Job(id="j-1", type="audio.transcribe", input="/in.wav", output="/out", params={})


@pytest.mark.parametrize("name,handler,car,expected", CASES, ids=[c[0] for c in CASES])
def test_execute_maps_errors_as_run_did(name, handler, car, expected):
    job = _job()
    assert jobs.execute(job, handler, JobContext(job), car) == expected
    # And `_run`, which now calls it, ends the job exactly as before the move.
    m = JobManager({"audio.transcribe": handler}, cancel_after_return=car)
    run_job = m.submit("audio.transcribe", "/in.wav", "/out", {})
    with m.cond:
        m.cond.wait_for(lambda: run_job.status in jobs.TERMINAL, 5)
    status, result, error = expected
    assert run_job.status == status
    assert run_job.result == (result if status == "done" else None)
    assert run_job.error == (error if status == "failed" else None)
