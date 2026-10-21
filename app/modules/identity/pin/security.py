"""Create, validate, and bind high-entropy device credentials for PIN access."""

import base64
import binascii
import hashlib
import re
import secrets

from app.modules.identity.pin.service import DeviceCredential

_DEVICE_CREDENTIAL_PATTERN = re.compile(r"^[A-Za-z0-9_-]{43}$")


class RandomDeviceCredentialIssuer:
    """Return 256 random bits while retaining only a SHA-256 database lookup key."""

    def issue(self) -> DeviceCredential:
        credential_bytes = secrets.token_bytes(32)
        client_value = base64.urlsafe_b64encode(credential_bytes).rstrip(b"=").decode("ascii")
        return DeviceCredential(
            client_value=client_value,
            lookup_key=hashlib.sha256(credential_bytes).digest(),
        )


class Sha256DeviceCredentialLookupKeyDeriver:
    """Derive lookup keys only from canonical 256-bit device credentials."""

    def derive(self, presented_credential: str) -> bytes | None:
        if _DEVICE_CREDENTIAL_PATTERN.fullmatch(presented_credential) is None:
            return None
        try:
            credential_bytes = base64.b64decode(
                presented_credential + "=",
                altchars=b"-_",
                validate=True,
            )
        except (ValueError, binascii.Error):
            return None
        if len(credential_bytes) != 32:
            return None
        return hashlib.sha256(credential_bytes).digest()


class LengthPrefixedPinSecretBinder:
    """Bind factors without ambiguous concatenation or persistent plaintext."""

    def bind(self, device_credential: str, pin: str) -> str:
        return f"{len(device_credential)}:{device_credential}{len(pin)}:{pin}"
