"""Verify Google identity at the external cryptographic trust boundary.

Google establishes identity; it does not issue Discordia sessions. Only Google's
fixed HTTPS JWKS endpoint is contacted, on bounded worker threads with a socket
timeout and cached keys. No provider token is stored, logged, or sent downstream.
"""

import hmac
import logging
import re

import jwt
from anyio import CapacityLimiter, to_thread
from email_validator import EmailNotValidError, validate_email
from jwt.exceptions import PyJWKClientConnectionError, PyJWKClientError

from app.modules.identity.federation.service import (
    FederationUnavailableError,
    GoogleIdentity,
    InvalidFederatedProofError,
)

logger = logging.getLogger(__name__)


class GoogleIdentityVerifier:
    """Verify signature, audience, issuer, times, verified email and attempt nonce.

    Public client IDs identify our application; they are not secrets. RS256 keys
    come only from Google, never token-supplied URLs. One process permits two
    blocking verifications at a time; cached JWKS live for five minutes and an
    unknown key ID triggers PyJWT's refresh. Connection failure is retryable,
    whereas an invalid signature or claim is an authentication rejection.
    """

    def __init__(self, client_id: str) -> None:
        """Configure a public audience and bounded verifier; fetch no keys until login."""
        self._client_id = client_id
        self._keys = jwt.PyJWKClient(
            "https://www.googleapis.com/oauth2/v3/certs", timeout=2, lifespan=300
        )
        self._limiter = CapacityLimiter(2)

    async def verify(self, proof: str, nonce: str) -> GoogleIdentity:
        """Keep HTTPS and cryptographic work outside the event loop and DB locks."""
        if not self._client_id:
            raise FederationUnavailableError
        return await to_thread.run_sync(self._verify, proof, nonce, limiter=self._limiter)

    def _verify(self, proof: str, nonce: str) -> GoogleIdentity:
        """Validate mandatory OIDC claims before exposing any provider identity.

        Failures are logged by exception class only: PyJWT's messages can quote
        claim values, and the proof itself is a bearer credential.
        """
        try:
            key = self._keys.get_signing_key_from_jwt(proof)
            claims = jwt.decode(
                proof,
                key.key,
                algorithms=["RS256"],
                audience=self._client_id,
                issuer=["accounts.google.com", "https://accounts.google.com"],
                leeway=30,
                options={
                    "require": ["iss", "aud", "exp", "iat", "sub", "nonce", "email"],
                    "strict_aud": True,
                },
            )
        except PyJWKClientConnectionError as error:
            logger.warning("Google signing keys unavailable")
            raise FederationUnavailableError from error
        except (jwt.InvalidTokenError, PyJWKClientError, ValueError) as error:
            logger.debug(
                "Google proof failed verification",
                extra={"failure_type": type(error).__name__},
            )
            raise InvalidFederatedProofError from error
        logger.debug("Google proof signature and claims verified")
        return _identity_from_claims(claims, nonce)


def _identity_from_claims(claims: dict, nonce: str) -> GoogleIdentity:
    """Use a stable subject and require verified, valid email and a bound nonce.

    Even a signed email does not prove ownership of an existing Discordia account:
    registration never verified its mailbox. The application requires that account's
    password for a first link rather than treating these provider facts as permission.
    """
    subject, email = claims.get("sub"), claims.get("email")
    supplied_nonce = claims.get("nonce")
    if (
        not isinstance(subject, str)
        or not 1 <= len(subject) <= 255
        or not isinstance(email, str)
        or len(email) > 254
        or claims.get("email_verified") is not True
        or not isinstance(supplied_nonce, str)
        or re.fullmatch(r"[a-f0-9]{64}", supplied_nonce) is None
        or not hmac.compare_digest(supplied_nonce, nonce)
    ):
        raise InvalidFederatedProofError
    email = email.strip().lower()
    try:
        validate_email(email, check_deliverability=False)
    except EmailNotValidError as error:
        raise InvalidFederatedProofError from error
    name = claims.get("name")
    display_name = name.replace("\x00", "").strip() if isinstance(name, str) else ""
    display_name = display_name[:100] or email.split("@")[0][:100]
    domain = claims.get("hd")
    authoritative = email.endswith("@gmail.com") or (
        isinstance(domain, str) and bool(domain.strip())
    )
    return GoogleIdentity(subject, email, display_name, authoritative)
