import pytest
from pydantic import ValidationError

from app.core.config import (
    CommunicationsSettings,
    DatabaseMigrationSettings,
    DatabaseSettings,
    Settings,
)


@pytest.mark.parametrize(
    "group",
    [
        ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"),
        ("CDN_UPLOAD_URL", "CDN_PUBLIC_URL", "CDN_UPLOAD_CREDENTIAL"),
    ],
)
@pytest.mark.parametrize("present", [(0,), (1,), (2,), (0, 1), (0, 2), (1, 2)])
def test_icon_provider_rejects_partial_configuration(monkeypatch, group, present):
    _set_runtime_environment(monkeypatch)
    for name in (
        *group,
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
        "CDN_UPLOAD_URL",
        "CDN_PUBLIC_URL",
        "CDN_UPLOAD_CREDENTIAL",
    ):
        monkeypatch.delenv(name, raising=False)
    values = (
        ("test-cloud", "test-key", "test-secret")
        if group[0].startswith("CLOUDINARY")
        else (
            "http://127.0.0.1:18009/upload",
            "http://127.0.0.1:18009/server-icons",
            "test-only-credential",
        )
    )
    for index in present:
        monkeypatch.setenv(group[index], values[index])
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize("environment", ["production", "render"])
def test_local_icon_provider_is_forbidden_in_production(monkeypatch, environment):
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("DISCORDIA_ENVIRONMENT", environment)
    monkeypatch.setenv("GATEWAY_SERVICE_CREDENTIAL", "test-only-gateway")
    monkeypatch.setenv("CDN_UPLOAD_URL", "http://127.0.0.1:18009/upload")
    monkeypatch.setenv("CDN_PUBLIC_URL", "http://127.0.0.1:18009/server-icons")
    monkeypatch.setenv("CDN_UPLOAD_CREDENTIAL", "test-only-credential")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize(
    "url",
    [
        "ftp://127.0.0.1/upload",
        "http://user:password@127.0.0.1/upload",
        "http://127.0.0.1/upload?credential=private",
        "http://127.0.0.1/upload#fragment",
    ],
)
def test_local_icon_configuration_rejects_unsafe_urls(monkeypatch, url):
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("CDN_UPLOAD_URL", url)
    monkeypatch.setenv("CDN_PUBLIC_URL", "http://127.0.0.1:18009/server-icons")
    monkeypatch.setenv("CDN_UPLOAD_CREDENTIAL", "test-only-credential")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_icon_credentials_are_masked_in_settings_representation(monkeypatch):
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("CLOUDINARY_CLOUD_NAME", "test-cloud")
    monkeypatch.setenv("CLOUDINARY_API_KEY", "test-only-key")
    monkeypatch.setenv("CLOUDINARY_API_SECRET", "test-only-secret")
    settings = Settings(_env_file=None)
    assert "test-only-secret" not in repr(settings)
    assert "test-only-key" not in repr(settings)


def _set_runtime_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Provide the unrelated required database settings for config tests."""
    monkeypatch.setenv("DATABASE_HOST", "servers-db")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_servers")
    monkeypatch.setenv("DATABASE_USER", "servers_service")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")


def test_settings_reads_nested_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("HEALTH_READINESS_TIMEOUT_SECONDS", "1.5")

    settings = Settings(_env_file=None)

    assert settings.database.host == "servers-db"
    assert settings.database.port == 5432
    assert settings.database.name == "discordia_servers"
    assert settings.database.user == "servers_service"
    assert settings.database.password.get_secret_value() == "not-a-real-secret"
    assert settings.health.readiness_timeout_seconds == 1.5


def test_settings_loads_secret_internal_service_authentication(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("INTERNAL_SERVICE_AUTH_HEADER", "X-Discordia-Internal")
    monkeypatch.setenv("INTERNAL_SERVICE_CREDENTIAL", "test-only-shared-credential")

    settings = Settings(_env_file=None)
    internal = settings.internal

    assert internal.service_auth_header == "X-Discordia-Internal"
    assert internal.service_credential.get_secret_value() == "test-only-shared-credential"
    assert "test-only-shared-credential" not in repr(settings)


def test_settings_loads_optional_communications_target_reader(monkeypatch) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("INTERNAL_SERVICE_CREDENTIAL", "test-only-shared-credential")
    monkeypatch.setenv("COMMUNICATIONS_BASE_URL", "http://communications:8003")
    monkeypatch.setenv("COMMUNICATIONS_TIMEOUT_SECONDS", "1.5")

    settings = Settings(_env_file=None)

    assert str(settings.communications.base_url) == "http://communications:8003/"
    assert settings.communications.timeout_seconds == 1.5


def test_communications_configuration_requires_internal_authentication(monkeypatch) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("COMMUNICATIONS_BASE_URL", "https://communications.example")
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize(
    "url",
    [
        "http://communications.example",
        "https://user:password@communications.example",
        "https://communications.example?token=private",
        "https://communications.example#fragment",
    ],
)
def test_communications_configuration_rejects_unsafe_urls(url) -> None:
    with pytest.raises(ValidationError):
        CommunicationsSettings(base_url=url)


@pytest.mark.parametrize(
    "credential",
    ["", "   ", "first\nsecond", "first\rsecond", "café"],
)
def test_internal_service_credential_must_be_nonblank_and_single_line(
    monkeypatch: pytest.MonkeyPatch,
    credential: str,
) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("INTERNAL_SERVICE_CREDENTIAL", credential)

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


@pytest.mark.parametrize(
    "header",
    ["X Service Authorization", "X-Service-Authorization:", "X-Service\nAuthorization"],
)
def test_internal_service_auth_header_must_be_an_http_token(
    monkeypatch: pytest.MonkeyPatch,
    header: str,
) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.setenv("INTERNAL_SERVICE_AUTH_HEADER", header)
    monkeypatch.setenv("INTERNAL_SERVICE_CREDENTIAL", "test-only-shared-credential")

    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_database_url_encodes_special_password_characters() -> None:
    database = DatabaseSettings(
        host="localhost",
        port=5432,
        name="discordia_servers",
        user="servers_service",
        password="characters:@/remain-valid",
    )

    assert database.url.drivername == "postgresql+asyncpg"
    assert database.url.password == "characters:@/remain-valid"
    assert database.url.database == "discordia_servers"


def test_database_password_is_required() -> None:
    with pytest.raises(ValidationError):
        DatabaseSettings(
            host="localhost",
            port=5432,
            name="discordia_servers",
            user="servers_service",
        )


def test_production_requires_gateway_service_credential(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DISCORDIA_ENVIRONMENT", "production")
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "discordia_servers")
    monkeypatch.setenv("DATABASE_USER", "runtime")
    monkeypatch.setenv("DATABASE_PASSWORD", "not-a-real-secret")
    monkeypatch.delenv("GATEWAY_SERVICE_CREDENTIAL", raising=False)

    with pytest.raises(ValidationError, match="GATEWAY_SERVICE_CREDENTIAL"):
        Settings(_env_file=None)


def test_migration_settings_do_not_require_runtime_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "service_database")
    monkeypatch.setenv("DATABASE_MIGRATION_USER", "migration_user")
    monkeypatch.setenv("DATABASE_MIGRATION_PASSWORD", "migration-password")
    monkeypatch.setenv("DATABASE_RUNTIME_ROLE", "runtime_user")
    monkeypatch.delenv("DATABASE_USER", raising=False)
    monkeypatch.delenv("DATABASE_PASSWORD", raising=False)

    migration = DatabaseMigrationSettings(_env_file=None)

    assert migration.database_host == "database"
    assert migration.database_name == "service_database"
    assert migration.database_migration_user == "migration_user"
    assert migration.database_migration_password.get_secret_value() == "migration-password"
    assert migration.database_runtime_role == "runtime_user"


@pytest.mark.parametrize(
    "runtime_role",
    ["MixedCase", "role-with-dash", "9starts_with_digit", "a" * 64, "role;SELECT 1"],
)
def test_migration_runtime_role_must_be_a_simple_postgresql_identifier(
    monkeypatch: pytest.MonkeyPatch,
    runtime_role: str,
) -> None:
    monkeypatch.setenv("DATABASE_HOST", "database")
    monkeypatch.setenv("DATABASE_PORT", "5432")
    monkeypatch.setenv("DATABASE_NAME", "service_database")
    monkeypatch.setenv("DATABASE_MIGRATION_USER", "migration_user")
    monkeypatch.setenv("DATABASE_MIGRATION_PASSWORD", "migration-password")
    monkeypatch.setenv("DATABASE_RUNTIME_ROLE", runtime_role)

    with pytest.raises(ValidationError):
        DatabaseMigrationSettings(_env_file=None)


def test_invitation_landing_url_is_optional_and_loaded_from_environment(monkeypatch) -> None:
    _set_runtime_environment(monkeypatch)
    monkeypatch.delenv("INVITATIONS_LANDING_URL", raising=False)
    assert Settings(_env_file=None).invitations.landing_url is None
    monkeypatch.setenv("INVITATIONS_LANDING_URL", "https://discordia-app.onrender.com/invite")
    assert str(Settings(_env_file=None).invitations.landing_url) == (
        "https://discordia-app.onrender.com/invite"
    )


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:5173/invite",
        "http://127.0.0.1:5173/invite",
        "https://discordia-app.onrender.com/invite",
    ],
)
def test_invitation_landing_urls_accept_https_or_local_development(url) -> None:
    from app.core.config import InvitationSettings

    assert str(InvitationSettings(landing_url=url).landing_url) == url


@pytest.mark.parametrize(
    "url",
    [
        "http://public.example/invite",
        "javascript:alert(1)",
        "https://name:password@example.com/invite",
        "https://example.com/invite?redirect=other",
        "https://example.com/invite#old-fragment",
        "not-a-url",
    ],
)
def test_invitation_landing_urls_reject_unsafe_or_ambiguous_targets(url) -> None:
    from app.core.config import InvitationSettings

    with pytest.raises(ValidationError):
        InvitationSettings(landing_url=url)
