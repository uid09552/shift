"""
Shift Planner NATS JetStream handler — processes scheduling requests
from a NATS queue and publishes results back on 'scheduling.results'.
"""

import asyncio
import json
import os
import logging

import nats
from nats.errors import TimeoutError as NatsTimeoutError
from nats.js.api import AckPolicy, ConsumerConfig, DeliverPolicy
from nats.js.errors import NotFoundError
from pydantic import ValidationError

from shift_planner import telemetry
from shift_planner.control import SolveControl
from shift_planner.models import SchedulingInput
from shift_planner.optimizer import solve

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

RESULTS_SUBJECT = "scheduling.results"

# How far a running job is, every couple of seconds: {job_id, phase, has_plan,
# seats_short, elapsed_seconds, seconds_since_improvement}. Plain NATS — a lost
# message only means an older number on the screen.
PROGRESS_SUBJECT = "scheduling.progress"

# The backend steers a job by {job_id, action}: "stop" ends the search and
# keeps the best plan so far, "cancel" drops the job, running or still queued.
CONTROL_SUBJECT = "scheduling.control"

# Durable, so the consumer remembers what it has acked across restarts. The
# stream keeps messages after they are acked (limits retention), and an
# ephemeral consumer starts from the first one every time — each restart
# re-solved every job ever queued.
#
# A *pull* consumer: a job is handed out when the planner asks for it. The push
# consumer used before (OLD_DURABLE_NAME) delivered every queued job at once,
# and those waiting behind a long solve ran into the ack wait and were
# redelivered — solved up to three times over.
DURABLE_NAME = "shift-planner-pull"
OLD_DURABLE_NAME = "shift-planner"

# A failing job is retried this often, then dropped. Unlimited (the default)
# turns one job that always fails into a solver running forever.
MAX_DELIVER = 3

# How often a job still being solved tells JetStream it is alive. The ack wait
# is 30s and a solve runs up to solver_time_limit_seconds (120 by default), so
# without this the job is redelivered mid-solve and solved again.
PROGRESS_INTERVAL_SECONDS = 10

# How long one request for the next job waits at the server before asking again.
FETCH_TIMEOUT_SECONDS = 20


class Jobs:
    """The jobs this planner is solving, and those cancelled before their turn."""

    # Enough for any real queue; keeps a long-running planner's memory flat.
    MAX_CANCELLED = 1000

    def __init__(self):
        self._running: dict[str, SolveControl] = {}
        self._cancelled: dict[str, None] = {}

    def start(self, job_id: str, control: SolveControl) -> None:
        self._running[job_id] = control

    def finish(self, job_id: str) -> None:
        self._running.pop(job_id, None)

    def is_cancelled(self, job_id: str) -> bool:
        return job_id in self._cancelled

    def command(self, job_id: str, action: str) -> None:
        if action not in ("stop", "cancel"):
            logger.warning(f"Unknown control action '{action}' (job_id={job_id})")
            return
        if action == "cancel":
            self._cancelled[job_id] = None
            while len(self._cancelled) > self.MAX_CANCELLED:
                self._cancelled.pop(next(iter(self._cancelled)))
        control = self._running.get(job_id)
        if control is not None:
            logger.info(f"{action} requested (job_id={job_id})")
            control.stop()

    async def on_message(self, msg) -> None:
        try:
            data = json.loads(msg.data.decode())
            self.command(str(data["job_id"]), data.get("action"))
        except Exception as e:
            logger.warning(f"Ignored a malformed control message: {e}")


async def _solve(msg, data: dict, control: SolveControl):
    """Run the solver off the event loop, reporting progress while it runs.

    solve() blocks for as long as the solve takes. On the event loop that
    starves the NATS client — no PONGs, no reading the socket, no ack — and the
    server drops the connection (broken pipe) and redelivers the job.
    """
    solving = asyncio.ensure_future(asyncio.to_thread(solve, data, control))
    while True:
        done, _ = await asyncio.wait({solving}, timeout=PROGRESS_INTERVAL_SECONDS)
        if done:
            return solving.result()
        try:
            await msg.in_progress()
        except Exception as e:
            logger.warning(f"Could not report progress to JetStream: {e}")


async def _ensure_stream(js, stream_name: str, subject: str):
    """Create the stream if the backend has not yet.

    Both sides create it (the backend in src/broker.rs), with the same config,
    so whichever starts first wins. Without this the planner raced the backend
    on startup and died with "stream not found".
    """
    try:
        await js.stream_info(stream_name)
    except NotFoundError:
        await js.add_stream(name=stream_name, subjects=[subject])
        logger.info(f"Created JetStream stream '{stream_name}' for subject '{subject}'")


async def _ensure_consumer(js, stream_name: str, subject: str) -> None:
    """The durable pull consumer. Taking over from the old push consumer it
    starts after what that one had finished, so no job is lost or solved again."""
    try:
        await js.consumer_info(stream_name, DURABLE_NAME)
    except NotFoundError:
        config = ConsumerConfig(
            durable_name=DURABLE_NAME,
            filter_subject=subject,
            ack_policy=AckPolicy.EXPLICIT,
            max_deliver=MAX_DELIVER,
        )
        try:
            old = await js.consumer_info(stream_name, OLD_DURABLE_NAME)
            config.deliver_policy = DeliverPolicy.BY_START_SEQUENCE
            config.opt_start_seq = (old.ack_floor.stream_seq if old.ack_floor else 0) + 1
        except NotFoundError:
            pass
        await js.add_consumer(stream_name, config)
        logger.info(f"Created pull consumer '{DURABLE_NAME}' on stream '{stream_name}'")
    try:
        await js.delete_consumer(stream_name, OLD_DURABLE_NAME)
        logger.info(f"Removed the old push consumer '{OLD_DURABLE_NAME}'")
    except NotFoundError:
        pass


async def handle_request(msg, nc, jobs: Jobs | None = None):
    """Handle incoming scheduling requests from NATS JetStream queue.

    The whole job runs inside a consumer span continuing the trace the backend
    started (it puts a ``traceparent`` in the payload, since NATS carries no
    headers), and the result is published with this planner's own traceparent
    so the backend can attach storing the result to the same trace.
    """
    jobs = jobs if jobs is not None else Jobs()
    job_id = None
    try:
        data = json.loads(msg.data.decode())
        job_id = data.get("job_id")
        logger.info(f"Received scheduling request via NATS (job_id={job_id})")

        if job_id is None:
            logger.warning("Message has no job_id — skipping (legacy message)")
            await msg.ack()
            return

        if jobs.is_cancelled(job_id):
            logger.info(f"Skipped a cancelled job (job_id={job_id})")
            await msg.ack()
            return

        subject = getattr(msg, "subject", "scheduling")
        with telemetry.consumer_span(
            f"process {subject}",
            data.get("traceparent"),
            **{
                "messaging.operation.name": "process",
                "messaging.destination.name": subject,
                "messaging.message.id": job_id,
            },
        ) as span:
            # Validate input data
            try:
                validated_input = SchedulingInput(**data)
                data = validated_input.model_dump()
            except ValidationError as e:
                logger.warning(f"Input validation failed: {e}")
                telemetry.set_attributes(span, **{"planner.status": "validation_error"})
                error_response = {
                    "job_id": job_id,
                    "status": "validation_error",
                    "message": f"Invalid input: {e.json()}",
                    "traceparent": telemetry.current_traceparent(),
                }
                await nc.publish(RESULTS_SUBJECT, json.dumps(error_response).encode())
                await msg.ack()
                return

            loop = asyncio.get_running_loop()

            def publish_progress(state: dict) -> None:
                """Called from the solver's threads."""
                message = json.dumps({"job_id": job_id, **state}).encode()
                asyncio.run_coroutine_threadsafe(nc.publish(PROGRESS_SUBJECT, message), loop)

            control = SolveControl(publish_progress)
            jobs.start(job_id, control)
            try:
                result = await _solve(msg, data, control)
            finally:
                jobs.finish(job_id)
            if jobs.is_cancelled(job_id):
                logger.info(f"Dropped the result of a cancelled job (job_id={job_id})")
                telemetry.set_attributes(span, **{"planner.status": "cancelled"})
                await msg.ack()
                return
            logger.info(f"Solved scheduling request (job_id={job_id}) - status: {result.status}")

            result_payload = result.model_dump()
            result_payload["job_id"] = job_id
            result_payload["traceparent"] = telemetry.current_traceparent()
            await nc.publish(RESULTS_SUBJECT, json.dumps(result_payload, default=str).encode())
            logger.info(f"Published result for job_id={job_id} to '{RESULTS_SUBJECT}'")

            await msg.ack()
    except Exception as e:
        logger.error(f"Error processing scheduling request (job_id={job_id}): {e}", exc_info=True)
        error_response = {
            "job_id": job_id,
            "status": "error",
            "message": str(e),
        }
        await nc.publish(RESULTS_SUBJECT, json.dumps(error_response).encode())
        await msg.nak()


async def start_server(queue_name: str, broker_url: str, stream_name: str):
    """Start the scheduler server and subscribe to NATS JetStream queue."""
    nc = None
    try:
        # The login comes from the environment so it is in no command line or log.
        password = os.environ.get("NATS_PASSWORD")
        login = {"user": os.environ.get("NATS_USER", "shift"), "password": password} if password else {}
        nc = await nats.connect(broker_url, **login)
        logger.info(f"Connected to NATS broker at {broker_url}")

        js = nc.jetstream()
        logger.info("JetStream context acquired")

        await _ensure_stream(js, stream_name, queue_name)

        await _ensure_consumer(js, stream_name, queue_name)
        jobs = Jobs()
        await nc.subscribe(CONTROL_SUBJECT, cb=jobs.on_message)
        sub = await js.pull_subscribe_bind(durable=DURABLE_NAME, stream=stream_name)
        logger.info(
            f"Pulling jobs from JetStream subject '{queue_name}' on stream '{stream_name}'"
        )

        logger.info("Scheduler server running. Waiting for requests...")

        while True:
            try:
                messages = await sub.fetch(1, timeout=FETCH_TIMEOUT_SECONDS)
            except NatsTimeoutError:
                continue  # nothing queued
            for msg in messages:
                await handle_request(msg, nc, jobs)

    except Exception as e:
        logger.error(f"Server error: {e}", exc_info=True)
        raise
    finally:
        if nc is not None:
            await nc.close()
