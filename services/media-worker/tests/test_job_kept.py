"""FR-863: the worker keeps a finished media job until one cancel reaches it.

A finished job used to be forgotten at the request that answered it: an answer lost on its way could not be asked for
again. Now it stays, result included, until a cancel (the engine's acknowledgement, or a lock's cancel) reaches it; that
cancel drops everything of the job's content and leaves a bare record that the next request for it removes.
"""
from __future__ import annotations

import threading
import time

from ao_worker import app, jobs
from ao_worker.jobs import JobManager

MARKER = "RECOGNISED-WORDS-0863"
LINK = "https://example.invalid/private/0863"


def _ocr_like(job, ctx):
    return {"output": job.output, "meta": {"pages": 1, "sidecarText": f"page one {MARKER}"}}


def _fails(job, ctx):
    raise jobs.JobError("OCR_FAILED", "the text recognition failed")


def _holds(obj, needle: str, seen: set | None = None) -> bool:
    """Whether `needle` is in any string reachable from `obj` (dicts, lists, tuples, a Job's attributes)."""
    seen = set() if seen is None else seen
    if id(obj) in seen:
        return False
    seen.add(id(obj))
    if isinstance(obj, str):
        return needle in obj
    if isinstance(obj, dict):
        return any(_holds(k, needle, seen) or _holds(v, needle, seen) for k, v in obj.items())
    if isinstance(obj, (list, tuple, set)):
        return any(_holds(v, needle, seen) for v in obj)
    if isinstance(obj, jobs.Job):
        return _holds(vars(obj), needle, seen)
    return False


def _done(worker, tmp_path, monkeypatch, handler=_ocr_like) -> str:
    monkeypatch.setitem(app.HANDLERS, "pdf.ocr", handler)
    job_id = worker.submit("pdf.ocr", str(tmp_path / f"in-{MARKER}.pdf"), str(tmp_path / f"out-{MARKER}.pdf"), {"languages": ["eng"]})
    deadline = time.monotonic() + 15
    while worker.server.manager.jobs[job_id].status not in jobs.TERMINAL and time.monotonic() < deadline:
        time.sleep(0.01)
    return job_id


def _until(job, timeout: float = 5) -> None:
    deadline = time.monotonic() + timeout
    while job.status not in jobs.TERMINAL and time.monotonic() < deadline:
        time.sleep(0.005)
    assert job.status in jobs.TERMINAL


# ---------- P1: kept ----------


def test_a_finished_job_answers_every_request_until_a_cancel_reaches_it(worker, tmp_path, monkeypatch):
    job_id = _done(worker, tmp_path, monkeypatch)
    first = worker.get(job_id)
    second = worker.get(job_id)
    assert first["status"] == "done" and MARKER in first["result"]["meta"]["sidecarText"]
    assert second == first
    assert job_id in worker.server.manager.jobs


def test_a_failed_job_is_kept_the_same_way(worker, tmp_path, monkeypatch):
    job_id = _done(worker, tmp_path, monkeypatch, _fails)
    first = worker.get(job_id)
    assert first["status"] == "failed" and first["error"]["code"] == "OCR_FAILED"
    assert worker.get(job_id) == first


# ---------- P2: acknowledged ----------


def test_one_cancel_drops_everything_of_a_finished_job_and_the_next_request_forgets_it(worker, tmp_path, monkeypatch):
    job_id = _done(worker, tmp_path, monkeypatch)
    assert worker.get(job_id)["status"] == "done"

    status, body = worker.request("POST", f"/jobs/{job_id}/cancel")
    assert status == 202
    assert body == {"id": job_id, "type": "pdf.ocr", "status": "cancelled", "progress": 1.0}
    record = worker.server.manager.jobs[job_id]
    assert record.result is None and record.error is None
    assert (record.input, record.output, record.params, record.workdir) == ("", "", {}, None)
    assert record.cancel_event.is_set()
    assert not _holds(worker.server.manager.jobs, MARKER)
    assert not _holds(list(worker.server.manager.queue), MARKER)

    status, body = worker.request("GET", f"/jobs/{job_id}")
    assert (status, body) == (200, {"id": job_id, "type": "pdf.ocr", "status": "cancelled", "progress": 1.0})
    assert job_id not in worker.server.manager.jobs
    assert worker.request("GET", f"/jobs/{job_id}")[0] == 404


def test_a_cancel_of_a_job_never_fetched_drops_it_the_same_way(worker, tmp_path, monkeypatch):
    job_id = _done(worker, tmp_path, monkeypatch)
    status, body = worker.request("POST", f"/jobs/{job_id}/cancel")
    assert (status, body["status"]) == (202, "cancelled") and "result" not in body
    assert not _holds(worker.server.manager.jobs, MARKER)
    assert worker.get(job_id)["status"] == "cancelled"
    assert worker.request("GET", f"/jobs/{job_id}")[0] == 404


def test_a_second_cancel_changes_nothing_more(worker, tmp_path, monkeypatch):
    job_id = _done(worker, tmp_path, monkeypatch)
    first = worker.request("POST", f"/jobs/{job_id}/cancel")
    assert worker.request("POST", f"/jobs/{job_id}/cancel") == first
    assert worker.get(job_id)["status"] == "cancelled"
    assert worker.request("POST", f"/jobs/{job_id}/cancel")[0] == 404


def test_a_cancel_of_a_failed_job_leaves_it_failed_with_its_error(worker, tmp_path, monkeypatch):
    job_id = _done(worker, tmp_path, monkeypatch, _fails)
    status, body = worker.request("POST", f"/jobs/{job_id}/cancel")
    assert status == 202
    assert body["status"] == "failed" and body["error"]["code"] == "OCR_FAILED" and "result" not in body
    record = worker.server.manager.jobs[job_id]
    assert (record.input, record.output, record.params) == ("", "", {})
    assert not _holds(worker.server.manager.jobs, MARKER)
    again = worker.get(job_id)
    assert again["status"] == "failed" and again["error"]["code"] == "OCR_FAILED"
    assert worker.request("GET", f"/jobs/{job_id}")[0] == 404


# ---------- P3: a cancel asked before the job ended is as it was ----------


def test_a_job_cancelled_while_it_ran_is_forgotten_at_the_request_that_answers_it(worker, tmp_path, monkeypatch):
    started, release = threading.Event(), threading.Event()

    def waits(job, ctx):
        started.set()
        release.wait(10)
        ctx.check_cancelled()
        return _ocr_like(job, ctx)

    monkeypatch.setitem(app.HANDLERS, "pdf.ocr", waits)
    job_id = worker.submit("pdf.ocr", str(tmp_path / "in.pdf"), str(tmp_path / "out.pdf"), {})
    assert started.wait(10)
    status, body = worker.request("POST", f"/jobs/{job_id}/cancel")
    assert (status, body["status"]) == (202, "running")
    release.set()
    assert worker.wait(job_id, 10) == {"id": job_id, "type": "pdf.ocr", "status": "cancelled", "progress": 0.0}
    assert worker.request("GET", f"/jobs/{job_id}")[0] == 404


# ---------- P4: a cancel that lands as the job ends ----------


def _manager(handler, **kw) -> JobManager:
    return JobManager({"pdf.ocr": handler}, keep_until_acknowledged=True, **kw)


def test_a_cancel_that_lands_after_the_last_check_still_leaves_no_result(monkeypatch):
    """The window of `_run`: the handler has returned and the cancel was not yet seen. The cancel finds the job
    running, so it is answered `running`; the job must then end `cancelled`, without its result."""
    m = _manager(_ocr_like)
    answers = []
    real = jobs._remove_workdir

    def cancel_in_the_window(job, delayed=False):
        answers.append(m.cancel(job.id).to_json())
        return real(job, delayed=delayed)

    monkeypatch.setattr(jobs, "_remove_workdir", cancel_in_the_window)
    job = m.submit("pdf.ocr", f"/in-{MARKER}.pdf", f"/nowhere/out-{MARKER}.pdf", {})
    _until(job)
    try:
        assert [a["status"] for a in answers] == ["running"] and "result" not in answers[0]
        assert job.status == "cancelled" and job.result is None
        assert not _holds(job.result, MARKER)
        fetched = m.get(job.id)
        assert fetched.to_json() == {"id": job.id, "type": "pdf.ocr", "status": "cancelled", "progress": 0.0}
        assert m.get(job.id) is None
    finally:
        m.shutdown()


def test_a_cancel_that_found_the_job_running_is_seen_when_its_end_is_written(monkeypatch):
    """The other half of the same window, with two threads: the cancel has looked at the job (running) and has not yet
    reached the job's own lock when the job's end is written. The cancel is registered under the manager's lock, where
    the end is written too, so the end sees it."""
    m = _manager(_ocr_like)
    real = jobs._remove_workdir
    answers = []

    def window(job, delayed=False):
        job.lock.acquire()  # held past the job's end: the cancel cannot get further than the manager's lock
        threading.Thread(target=lambda: answers.append(m.cancel(job.id).to_json()), daemon=True).start()
        time.sleep(0.3)
        return real(job, delayed=delayed)

    monkeypatch.setattr(jobs, "_remove_workdir", window)
    job = m.submit("pdf.ocr", f"/in-{MARKER}.pdf", f"/nowhere/out-{MARKER}.pdf", {})
    _until(job)
    try:
        assert (job.status, job.result) == ("cancelled", None)
    finally:
        job.lock.release()
        m.shutdown()
    deadline = time.monotonic() + 5
    while not answers and time.monotonic() < deadline:
        time.sleep(0.01)
    assert [a["status"] for a in answers] in (["running"], ["cancelled"]) and "result" not in answers[0]


def test_a_job_that_failed_stays_failed_when_a_cancel_lands_in_that_window(monkeypatch):
    """Only a job that was done turns cancelled in the window: one that failed keeps its state and its error, and is
    forgotten at the request that answers it (a cancel was asked)."""
    m = _manager(_fails)
    answers = []
    real = jobs._remove_workdir

    def cancel_in_the_window(job, delayed=False):
        answers.append(m.cancel(job.id).to_json())
        return real(job, delayed=delayed)

    monkeypatch.setattr(jobs, "_remove_workdir", cancel_in_the_window)
    job = m.submit("pdf.ocr", f"/in-{MARKER}.pdf", f"/nowhere/out-{MARKER}.pdf", {})
    _until(job)
    try:
        assert [a["status"] for a in answers] == ["running"]
        assert job.status == "failed" and job.result is None
        fetched = m.get(job.id).to_json()
        assert fetched["status"] == "failed" and fetched["error"]["code"] == "OCR_FAILED" and "result" not in fetched
        assert m.get(job.id) is None
    finally:
        m.shutdown()


def test_a_job_cancelled_while_it_waited_for_its_turn_is_forgotten_at_the_request_that_answers_it():
    """A queued job's cancel counts as a cancel asked: the keeping manager forgets the job at its fetch, as before."""
    started, release = threading.Event(), threading.Event()

    def waits(job, ctx):
        started.set()
        release.wait(10)
        return {"output": job.output}

    m = _manager(waits, max_running=1)
    try:
        first = m.submit("pdf.ocr", "/in-a.pdf", "/nowhere/a.pdf", {})
        assert started.wait(5)
        second = m.submit("pdf.ocr", "/in-b.pdf", "/nowhere/b.pdf", {})
        assert second.status == "queued"
        assert m.cancel(second.id).to_json()["status"] == "cancelled"
        assert m.get(second.id).to_json()["status"] == "cancelled"
        assert m.get(second.id) is None and second.id not in m.jobs
        assert first.status == "running"
    finally:
        release.set()
        m.shutdown()


def test_a_tool_install_that_completed_in_that_window_is_still_installed(monkeypatch):
    m = JobManager({"tool.install": lambda job, ctx: {"tool": "ffmpeg", "installed": ["ffmpeg"]}}, max_running=1, cancel_after_return=False)
    real = jobs._remove_workdir

    def cancel_in_the_window(job, delayed=False):
        m.cancel(job.id)
        return real(job, delayed=delayed)

    monkeypatch.setattr(jobs, "_remove_workdir", cancel_in_the_window)
    job = m.submit("tool.install", "ffmpeg", "/x", {})
    _until(job)
    try:
        assert job.status == "done" and job.result == {"tool": "ffmpeg", "installed": ["ffmpeg"]}
    finally:
        m.shutdown()


def test_the_state_and_the_result_of_a_job_appear_together(monkeypatch):
    """A cancel must find a job either running (then no result is ever set) or ended with all of its end: the end
    is written under the manager's lock. Seen here from a thread that holds that lock while the job ends."""
    m = _manager(_ocr_like)
    in_window, go_on = threading.Event(), threading.Event()
    real = jobs._remove_workdir

    def hold(job, delayed=False):
        in_window.set()
        go_on.wait(10)
        return real(job, delayed=delayed)

    monkeypatch.setattr(jobs, "_remove_workdir", hold)
    job = m.submit("pdf.ocr", "/in.pdf", "/nowhere/out.pdf", {})
    try:
        assert in_window.wait(10)
        with m.cond:
            go_on.set()
            time.sleep(0.3)  # the job's thread is now at its end and must wait for this lock
            assert (job.status, job.result, job.finished) == ("running", None, None)
        _until(job)
        assert job.status == "done" and MARKER in job.result["meta"]["sidecarText"]
    finally:
        m.shutdown()


# ---------- P4b: a request being answered is not robbed ----------


def test_a_cancel_does_not_take_the_result_from_an_answer_being_written():
    m = _manager(_ocr_like)
    job = m.submit("pdf.ocr", f"/in-{MARKER}.pdf", f"/nowhere/out-{MARKER}.pdf", {"languages": ["eng"]})
    _until(job)
    try:
        fetched = m.get(job.id)
        before = fetched.to_json()
        bare = m.cancel(job.id)
        assert bare is not fetched
        assert fetched.to_json() == before and fetched.status == "done" and MARKER in fetched.result["meta"]["sidecarText"]
        assert bare.to_json() == {"id": job.id, "type": "pdf.ocr", "status": "cancelled", "progress": 1.0}
        assert m.jobs[job.id] is bare and not _holds(m.jobs, MARKER)
        assert (bare.created, bare.finished) == (fetched.created, fetched.finished)
    finally:
        m.shutdown()


# ---------- P5: the bound ----------


def test_a_kept_job_that_nobody_acknowledges_expires(monkeypatch):
    for nudge in ("submit", "get", "cancel"):
        m = _manager(_ocr_like)
        job = m.submit("pdf.ocr", "/in.pdf", "/nowhere/out.pdf", {})
        _until(job)
        try:
            assert m.get(job.id) is job and job.id in m.jobs
            job.finished = time.time() - jobs.RETAIN_FINISHED_SEC - 1
            if nudge == "submit":
                _until(m.submit("pdf.ocr", "/in2.pdf", "/nowhere/out2.pdf", {}))
            elif nudge == "get":
                assert m.get("another") is None
            else:
                assert m.cancel("another") is None
            assert job.id not in m.jobs, nudge
        finally:
            m.shutdown()


def test_the_bare_record_a_cancel_left_expires_too():
    m = _manager(_ocr_like)
    job = m.submit("pdf.ocr", "/in.pdf", "/nowhere/out.pdf", {})
    _until(job)
    try:
        bare = m.cancel(job.id)
        assert bare.finished == job.finished and job.id in m.jobs
        bare.finished = time.time() - jobs.RETAIN_FINISHED_SEC - 1
        assert m.get("another") is None
        assert job.id not in m.jobs
    finally:
        m.shutdown()


# ---------- P6: only the media lane keeps; everything else is as it was ----------


def test_only_the_media_lane_of_the_worker_keeps_finished_jobs(worker):
    assert worker.server.manager.keep_until_acknowledged is True
    assert worker.server.tool_manager.keep_until_acknowledged is False
    assert JobManager({}).keep_until_acknowledged is False


def test_a_tool_job_is_forgotten_at_the_request_that_answers_it_and_a_late_cancel_returns_it_whole(worker):
    done = {"tool": "ffmpeg", "action": "install", "installed": ["ffmpeg"], "updated": [], "skipped": []}
    tm = worker.server.tool_manager
    tm.handlers = {"tool.install": lambda job, ctx: dict(done)}

    job = tm.submit("tool.install", "ffmpeg", "/x", {})
    _until(job)
    status, body = worker.request("POST", f"/jobs/{job.id}/cancel")
    assert (status, body["status"], body["result"]) == (202, "done", done)
    assert tm.jobs[job.id] is job and job.result == done
    assert worker.get(job.id)["result"] == done
    assert job.id not in tm.jobs
    assert worker.request("GET", f"/jobs/{job.id}")[0] == 404
