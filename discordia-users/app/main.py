"""Process entrypoint served by Uvicorn as ``app.main:app``.

Logging is configured here rather than in the application factory because it
changes process-wide state: Uvicorn imports this module after installing its own
log handlers and before writing its startup lines, which is the one moment when
they can be replaced for the whole process. The factory stays free of global side
effects so tests can build many applications.
"""

from app.core.config import LoggingSettings
from app.core.factory import create_app
from app.core.logs import configure_logging

configure_logging(LoggingSettings().level)
app = create_app()
