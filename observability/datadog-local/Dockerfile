FROM python:3.13.15-slim-bookworm
WORKDIR /emulator
RUN useradd --uid 10001 --no-create-home app
COPY --chown=app:app store.py server.py dashboard.html dashboard.js dashboard.css ./
USER app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8080
CMD ["python", "server.py"]
