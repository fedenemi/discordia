from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import Settings
from app.db.session import create_database_engine, create_session_factory


async def test_engine_and_session_factory_do_not_share_sessions(settings: Settings) -> None:
    engine = create_database_engine(settings)

    try:
        assert isinstance(engine, AsyncEngine)
        assert engine.sync_engine.hide_parameters is True
        assert engine.pool.size() == settings.database.pool_size
        session_factory = create_session_factory(engine)
        first_session = session_factory()
        second_session = session_factory()

        try:
            assert isinstance(first_session, AsyncSession)
            assert first_session is not second_session
        finally:
            await first_session.close()
            await second_session.close()
    finally:
        await engine.dispose()
