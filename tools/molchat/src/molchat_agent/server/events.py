"""SSE primitives for the sidecar API (one JSON object per data event)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from typing import Any

#: Standard RFC 8895 SSE comment frame (ignored by SSE parsers). Sending one
#: shortly after real data flushes WebKitGTK/libsoup-3.0's internal chunked
#: `SoupFilterInputStream` / `FetchResponseBodyLoader` buffer so host-bridge
#: requests (`case_create`, `cases_list`, …) never stall waiting for the next
#: TCP write.
SSE_KEEPALIVE = b": \n\n"


def encode_event(payload: dict[str, Any], *, event: str | None = None) -> bytes:
    """Encode one server-sent event (UTF-8, LF only, no buffering games)."""
    text = f"event: {event}\n" if event else ""
    text += f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
    return text.encode("utf-8")


async def with_sse_flush(
    source: AsyncIterator[bytes],
    *,
    flush_delay_s: float = 0.025,
    retry_flush_s: float = 0.25,
    keepalive_s: float = 2.0,
) -> AsyncIterator[bytes]:
    """Stream SSE chunks with non-cancelling idle flush & keepalive comments.

    Drives ``source`` inside one persistent task so ``contextvars`` (e.g.
    ``lang.using``) stay on a single context and keepalive timeouts never
    cancel the underlying turn/workflow generator. After any data chunk, if
    the producer stays silent for ``flush_delay_s`` (e.g., awaiting a host
    action or LLM call), a 4-byte SSE comment frame wakes WebKitGTK/libsoup's
    stream reader immediately, followed by one ``retry_flush_s`` follow-up and
    periodic ``keepalive_s`` pings.
    """
    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

    async def _pump() -> None:
        try:
            async for chunk in source:
                await queue.put(("data", chunk))
        except BaseException as exc:  # noqa: BLE001 - forward exact failure to stream consumer
            await queue.put(("exc", exc))
        else:
            await queue.put(("eof", None))

    pump = asyncio.create_task(_pump())
    # 0 = idle (keepalive_s), 1 = just sent data (flush_delay_s), 2 = follow-up (retry_flush_s)
    flush_stage = 0
    try:
        while True:
            timeout = (
                flush_delay_s if flush_stage == 1
                else (retry_flush_s if flush_stage == 2 else keepalive_s)
            )
            try:
                kind, payload = await asyncio.wait_for(queue.get(), timeout=timeout)
            except asyncio.TimeoutError:
                yield SSE_KEEPALIVE
                flush_stage = 2 if flush_stage == 1 else 0
                continue
            if kind == "eof":
                return
            if kind == "exc":
                raise payload
            yield payload
            flush_stage = 1
    finally:
        if not pump.done():
            pump.cancel()
        try:
            await pump
        except BaseException:  # noqa: BLE001 - cleanup on disconnect/error
            pass


SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
    "X-Content-Type-Options": "nosniff",
}
