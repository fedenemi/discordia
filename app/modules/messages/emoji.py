"""Validate complete Unicode reaction identities using the pinned emoji dependency.

Presentation selectors do not create another reaction identity. Skin tones, ZWJ
components and flags do: only catalog-listed complete sequences are accepted.
The dependency supplies the Unicode data locally without runtime network requests.
"""

import emoji


def canonical_emoji(value: str) -> str:
    """Return one complete emoji's fully-qualified Unicode presentation.

    Exact catalog lookup rejects text, multiple emojis and malformed selectors;
    component-only entries are excluded because a tone alone is not a reaction.
    Converting the official name back to Unicode unifies presentation variants
    without changing skin tones or ZWJ composition. Names are never persisted.
    """
    data = emoji.EMOJI_DATA.get(value)
    if data is None or data["status"] == emoji.STATUS["component"]:
        raise ValueError("A complete standard Unicode emoji is required")
    return emoji.emojize(data["en"])
