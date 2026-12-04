"""Process entry point: configure logging, then build the application."""

from app.core.config import LoggingSettings
from app.core.factory import create_app
from app.core.logs import configure_logging

configure_logging(LoggingSettings().log_level)
app = create_app()
