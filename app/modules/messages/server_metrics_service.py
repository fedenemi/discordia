"""Authorize metric reads and foreground observations before persistence.

Servers remains the authority for membership and administration. Keeping this
decision outside transport and persistence prevents either browser hints or
stored activity from becoming an authorization shortcut.
"""

from app.core.metrics import MetricPeriod


class ServerMetricDenied(Exception):
    """Carry only the safe Servers denial category, without upstream response data."""

    def __init__(self, status: int):
        self.status = status


async def read_server_metrics(repository, verifier, actor, server_id, start, end):
    """Require a fresh administrator decision before reading any activity values."""
    status = await verifier.server_metrics_access(actor, server_id)
    if status != 200:
        raise ServerMetricDenied(status)
    return await repository.read(server_id, MetricPeriod.resolve(start, end))


async def read_staff_server_metrics(repository, is_staff, server_id, start, end):
    """Let global staff read one server's counters for an investigation dossier.

    Platform staff authority is the Gateway-confirmed Users flag, not a community
    role, so no Servers administration decision is requested: staff investigate
    servers they never joined, including suspended ones. Authorization precedes
    period resolution and every read. The counters are content-free; staff learn
    daily message and active-member totals, never message text or member identities.

    Communications does not own server existence. An unknown or deleted server
    returns the same zero-valued, coverage-qualified series as a silent one; the
    Backoffice composes this read with the Servers-owned dossier for that answer.
    """
    if not is_staff:
        raise ServerMetricDenied(403)
    return await repository.read(server_id, MetricPeriod.resolve(start, end))


async def record_server_activity(repository, verifier, actor, server_id):
    """Admit only current members; identity and UTC dates never come from the body.

    The current membership check can race with departure like other current
    access decisions. The owning MongoDB transaction additionally fences terminal
    server deletion, preventing a late observation from recreating purged rows.
    """
    if await verifier.get_navigation_membership(actor, server_id) is None:
        raise ServerMetricDenied(404)
    await repository.record_activity(server_id, actor)
