import pytest

from app.modules.presence.service import effective_presence_for_activity as status


@pytest.mark.parametrize(
    ("preference", "live", "recent", "expected"),
    [
        ("invisible", True, True, "offline"),
        ("invisible", True, False, "offline"),
        ("automatic", False, True, "offline"),
        ("do_not_disturb", False, True, "offline"),
        ("do_not_disturb", True, False, "do_not_disturb"),
        ("automatic", True, True, "online"),
        ("automatic", True, False, "idle"),
    ],
)
def test_effective_presence(preference, live, recent, expected):
    assert status(preference, live, recent) == expected


def test_invalid_preference_does_not_default_to_automatic():
    with pytest.raises(ValueError):
        status("unknown", True, True)
