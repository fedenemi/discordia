"""Define password policy shared by identity credential-changing workflows.

Registration and password recovery establish the same account credential, so they
must enforce one inspectable strength rule. Hashing remains a separate concrete
security adapter because policy should reject weak input before memory-hard work.
"""


class WeakPasswordError(Exception):
    """Reject a password that does not satisfy the account credential policy."""


def require_strong_password(password: str) -> None:
    """Require the parent story's minimum password composition policy."""
    has_uppercase = any(character.isupper() for character in password)
    has_lowercase = any(character.islower() for character in password)
    has_ascii_digit = any("0" <= character <= "9" for character in password)
    if len(password) < 8 or not has_uppercase or not has_lowercase or not has_ascii_digit:
        raise WeakPasswordError
