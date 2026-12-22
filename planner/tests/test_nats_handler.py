"""The queue handler: one job at a time, progress out, stop and cancel in."""

import asyncio
import json
from types import SimpleNamespace

from nats.js.api import DeliverPolicy
from nats.js.errors import NotFoundError

import shift_planner.nats_handler as handler
from helpers import MONDAY, payload, person, shift, ward
from shift_planner.optimizer import solve as real_solve


class Msg:
    subject = "scheduling"

    def __init__(self, job_id):
        data = payload(MONDAY, 1, [shift("d")], [ward("w", ["d"])], [person("a", ["d"])])
        self.data = json.dumps({**data, "job_id": job_id}, default=str).encode()
        self.done = None

    async def ack(self):
        self.done = "ack"

    async def nak(self):
        self.done = "nak"

    async def in_progress(self):
        pass


class Nc:
    def __init__(self):
        self.sent = []

    async def publish(self, subject, data):
        self.sent.append((subject, json.loads(data)))

    def on(self, subject):
        return [d for s, d in self.sent if s == subject]


def _control(job_id, action):
    return SimpleNamespace(data=json.dumps({"job_id": job_id, "action": action}).encode())


def test_a_result_and_progress_are_published():
    async def go():
        nc, msg = Nc(), Msg("j")
        await handler.handle_request(msg, nc)
        await asyncio.sleep(0.05)
        return nc, msg

    nc, msg = asyncio.run(go())
    [result] = nc.on(handler.RESULTS_SUBJECT)
    assert (result["job_id"], result["status"], msg.done) == ("j", "optimal", "ack")
    progress = nc.on(handler.PROGRESS_SUBJECT)
    assert progress and all(p["job_id"] == "j" for p in progress)


def test_a_job_cancelled_in_the_queue_is_never_solved(monkeypatch):
    monkeypatch.setattr(handler, "solve", lambda *_: 1 / 0)

    async def go():
        nc, msg, jobs = Nc(), Msg("j"), handler.Jobs()
        await jobs.on_message(_control("j", "cancel"))
        await handler.handle_request(msg, nc, jobs)
        return nc, msg

    nc, msg = asyncio.run(go())
    assert (nc.sent, msg.done) == ([], "ack")


def _steer(monkeypatch, action):
    """Runs a job that only ends when it is told to."""
    def solve(data, control):
        assert control._stop.wait(10), "never told to stop"
        return real_solve(data)

    monkeypatch.setattr(handler, "solve", solve)

    async def go():
        nc, msg, jobs = Nc(), Msg("j"), handler.Jobs()
        job = asyncio.create_task(handler.handle_request(msg, nc, jobs))
        await asyncio.sleep(0.1)
        await jobs.on_message(_control("other", action))
        await asyncio.sleep(0.1)
        assert not job.done()
        await jobs.on_message(_control("j", action))
        await job
        return nc.on(handler.RESULTS_SUBJECT), msg.done

    return asyncio.run(go())


def test_stop_publishes_the_plan_so_far(monkeypatch):
    results, done = _steer(monkeypatch, "stop")
    assert len(results) == 1 and done == "ack"


def test_cancel_drops_a_running_job(monkeypatch):
    assert _steer(monkeypatch, "cancel") == ([], "ack")


def test_malformed_control_messages_are_ignored():
    jobs = handler.Jobs()
    for data in (b"", b"[]", b"{}", b'{"job_id": "j", "action": "explode"}'):
        asyncio.run(jobs.on_message(SimpleNamespace(data=data)))
    assert not jobs.is_cancelled("j")


class Js:
    def __init__(self, **consumers):
        self.consumers = consumers

    async def consumer_info(self, _stream, name):
        if name.replace("-", "_") not in self.consumers:
            raise NotFoundError
        return self.consumers[name.replace("-", "_")]

    async def add_consumer(self, _stream, config):
        self.consumers["shift_planner_pull"] = config

    async def delete_consumer(self, _stream, name):
        if self.consumers.pop(name.replace("-", "_"), None) is None:
            raise NotFoundError


def test_the_pull_consumer_carries_on_where_the_push_consumer_was():
    js = Js(shift_planner=SimpleNamespace(ack_floor=SimpleNamespace(stream_seq=41)))
    asyncio.run(handler._ensure_consumer(js, "S", "scheduling"))
    assert list(js.consumers) == ["shift_planner_pull"]
    config = js.consumers["shift_planner_pull"]
    assert (config.deliver_policy, config.opt_start_seq) == (DeliverPolicy.BY_START_SEQUENCE, 42)
    asyncio.run(handler._ensure_consumer(js, "S", "scheduling"))
    assert js.consumers["shift_planner_pull"] is config


def test_a_fresh_pull_consumer_reads_the_whole_queue():
    js = Js()
    asyncio.run(handler._ensure_consumer(js, "S", "scheduling"))
    assert js.consumers["shift_planner_pull"].opt_start_seq is None
