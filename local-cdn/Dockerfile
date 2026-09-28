FROM python:3.13.15-slim-bookworm

RUN groupadd --system app \
    && useradd --system --gid app --no-create-home app \
    && install -d -o app -g app /data/avatars

COPY --chown=app:app server.py /app/server.py

USER app

EXPOSE 8000

CMD ["python", "/app/server.py"]
