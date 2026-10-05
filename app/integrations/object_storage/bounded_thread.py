"""Keep blocking storage work bounded until its worker thread has finished."""

import asyncio
from collections.abc import Callable
from contextlib import suppress

import anyio


def _finish_worker[Result](
    task: asyncio.Task[Result],
    semaphore: asyncio.Semaphore,
    on_done: Callable[[], None] | None,
) -> None:
    """Consume worker failures and release resources only after thread completion."""
    with suppress(asyncio.CancelledError):
        task.exception()
    try:
        if on_done is not None:
            on_done()
    finally:
        semaphore.release()


async def run_bounded_thread[Result](
    semaphore: asyncio.Semaphore,
    function: Callable[[], Result],
    *,
    on_done: Callable[[], None] | None = None,
) -> Result:
    """Run synchronous I/O without freeing its concurrency slot on cancellation.

    Cancelling the awaiting coroutine must not be confused with stopping the
    operating-system thread. The caller still receives cancellation promptly,
    while the shielded worker retains its semaphore slot and any borrowed resource
    until the function actually returns. ``on_done`` also runs if scheduling fails,
    so a resource acquired before this helper is never stranded before work starts.
    """
    acquired = False
    try:
        await semaphore.acquire()
        acquired = True
        worker = anyio.to_thread.run_sync(function)
        try:
            task = asyncio.create_task(worker)
        except BaseException:
            worker.close()
            raise
    except BaseException as failure:
        if acquired:
            semaphore.release()
        if on_done is not None:
            try:
                on_done()
            except Exception as cleanup_error:
                failure.add_note(f"Resource cleanup also failed: {cleanup_error!r}")
        raise

    task.add_done_callback(lambda completed: _finish_worker(completed, semaphore, on_done))
    return await asyncio.shield(task)
