"""Shared seams for the community service unit tests."""

from unittest.mock import Mock, patch

import pytest


@pytest.fixture(autouse=True)
def navigation_events():
    """Capture navigation live events instead of writing them through a fake server.

    These unit tests replace the server row with a small stand-in that has no
    live sequence, because they exercise authorization and conflict rules. The
    real recording, sequence ordering and payload are covered against PostgreSQL
    in ``tests/integration/test_live_events.py``. Tests that care whether a
    mutation announces itself assert on the returned mock.
    """
    recorder = Mock()
    with (
        patch("app.modules.community.service.record_navigation_changed", recorder),
        patch("app.modules.community.ordering.record_navigation_changed", recorder),
    ):
        yield recorder
