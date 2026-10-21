import base64
import hashlib

from app.modules.identity.pin.security import (
    LengthPrefixedPinSecretBinder,
    RandomDeviceCredentialIssuer,
    Sha256DeviceCredentialLookupKeyDeriver,
)


def test_device_credential_contains_256_random_bits_and_stores_only_a_hash() -> None:
    credential = RandomDeviceCredentialIssuer().issue()
    credential_bytes = base64.urlsafe_b64decode(credential.client_value + "=")

    assert len(credential.client_value) == 43
    assert len(credential_bytes) == 32
    assert credential.lookup_key == hashlib.sha256(credential_bytes).digest()
    assert credential.client_value.encode() not in credential.lookup_key


def test_device_lookup_accepts_only_canonical_issued_credentials() -> None:
    credential = RandomDeviceCredentialIssuer().issue()
    deriver = Sha256DeviceCredentialLookupKeyDeriver()

    assert deriver.derive(credential.client_value) == credential.lookup_key
    assert deriver.derive(credential.client_value + "=") is None
    assert deriver.derive("not-a-device-credential") is None


def test_pin_binding_is_unambiguous_between_both_factors() -> None:
    binder = LengthPrefixedPinSecretBinder()

    assert binder.bind("ab", "123456") != binder.bind("a", "b123456")
    assert binder.bind("ab", "123456") == "2:ab6:123456"
