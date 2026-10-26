"""Relay only an explicitly selected disposable MongoDB test endpoint.

This optional fixture adapter lets a compatible-kernel MongoDB VM participate in
Docker acceptance tests. It contains no authentication or domain logic; MongoDB
still owns replica-set transactions and scoped runtime/migration authentication.
"""

import asyncio
import sys


async def relay(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    finally:
        writer.close()
        await writer.wait_closed()


async def connection(reader, writer):
    try:
        upstream_reader, upstream_writer = await asyncio.open_connection(
            sys.argv[1], int(sys.argv[2])
        )
        await asyncio.gather(relay(reader, upstream_writer), relay(upstream_reader, writer))
    except (OSError, ConnectionError):
        writer.close()


async def main():
    server = await asyncio.start_server(connection, "0.0.0.0", 27017)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
