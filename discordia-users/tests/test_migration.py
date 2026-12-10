import ast
from pathlib import Path


def test_initial_revision_is_an_explicit_frozen_schema_snapshot() -> None:
    revision_path = Path("alembic/versions/0001_identity_schema.py")
    source = revision_path.read_text(encoding="utf-8")
    module = ast.parse(source)
    imported_roots = set()
    for node in ast.walk(module):
        if isinstance(node, ast.Import):
            imported_roots.update(alias.name.split(".", maxsplit=1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module is not None:
            imported_roots.add(node.module.split(".", maxsplit=1)[0])

    assert "app" not in imported_roots
    assert source.count("op.create_table(") == 6
    assert 'revision: str = "0001_identity_schema"' in source


def test_user_blocks_revision_is_additive_and_least_privileged() -> None:
    revision_path = Path("alembic/versions/0002_user_blocks.py")
    source = revision_path.read_text(encoding="utf-8")
    module = ast.parse(source)
    imported_roots = set()
    for node in ast.walk(module):
        if isinstance(node, ast.Import):
            imported_roots.update(alias.name.split(".", maxsplit=1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module is not None:
            imported_roots.add(node.module.split(".", maxsplit=1)[0])

    assert "app" not in imported_roots
    assert source.count("op.create_table(") == 1
    assert 'revision: str = "0002_user_blocks"' in source
    assert 'down_revision: str | Sequence[str] | None = "0001_identity_schema"' in source
    assert "GRANT SELECT, INSERT, DELETE ON TABLE public.user_blocks" in source
    assert "GRANT SELECT, INSERT, UPDATE" not in source


def test_device_pin_revision_is_additive_and_does_not_import_runtime_models() -> None:
    revision_path = Path("alembic/versions/0002_device_pin_credentials.py")
    source = revision_path.read_text(encoding="utf-8")
    module = ast.parse(source)
    imported_roots = set()
    for node in ast.walk(module):
        if isinstance(node, ast.Import):
            imported_roots.update(alias.name.split(".", maxsplit=1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module is not None:
            imported_roots.add(node.module.split(".", maxsplit=1)[0])

    assert "app" not in imported_roots
    assert source.count("op.create_table(") == 1
    assert 'revision: str = "0002_device_pin_credentials"' in source
    assert 'down_revision: str | Sequence[str] | None = "0001_identity_schema"' in source


def test_pin_merge_revision_joins_both_integrated_heads_without_schema_writes() -> None:
    revision_path = Path("alembic/versions/0004_merge_pin_identity_heads.py")
    source = revision_path.read_text(encoding="utf-8")

    assert 'revision: str = "0004_merge_pin_identity_heads"' in source
    assert '"0003_merge_identity_heads"' in source
    assert '"0002_device_pin_credentials"' in source
    assert "op." not in source


def test_two_factor_revision_is_additive_and_least_privileged() -> None:
    revision_path = Path("alembic/versions/0005_two_factor_authentication.py")
    source = revision_path.read_text(encoding="utf-8")
    module = ast.parse(source)
    imported_roots = set()
    for node in ast.walk(module):
        if isinstance(node, ast.Import):
            imported_roots.update(alias.name.split(".", maxsplit=1)[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module is not None:
            imported_roots.add(node.module.split(".", maxsplit=1)[0])

    assert "app" not in imported_roots
    assert source.count("op.create_table(") == 3
    assert 'revision: str = "0005_two_factor_authentication"' in source
    assert 'down_revision: str | Sequence[str] | None = "0004_merge_pin_identity_heads"' in source
    assert source.count("GRANT SELECT, INSERT, UPDATE, DELETE") == 1
