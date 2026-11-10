"""Apply the public presence policy to a shared live-connection aggregate.

The caller must obtain preferences from Users and lease activity from MongoDB. An
unavailable preference is never replaced by automatic: doing so could disclose a
user's activity while their saved preference is invisible.
"""

from typing import Literal

ActivityPreference = Literal["automatic", "do_not_disturb", "invisible"]
PresenceStatus = Literal["offline", "online", "idle", "do_not_disturb"]


def effective_presence_for_activity(
    preference: ActivityPreference, has_live_connection: bool, has_recent_interaction: bool
) -> PresenceStatus:
    """Mask private preferences before publishing the shared activity aggregate.

    MongoDB callers provide an aggregate that already excludes expired leases. The
    preference must be freshly obtained from Users; missing profiles are handled by
    the caller, and an unavailable Users request must never be given a default.
    """
    if preference not in ("automatic", "do_not_disturb", "invisible"):
        raise ValueError("invalid activity preference")
    if preference == "invisible" or not has_live_connection:
        return "offline"
    if preference == "do_not_disturb":
        return "do_not_disturb"
    return "online" if has_recent_interaction else "idle"
