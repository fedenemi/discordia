FROM python:3.13.15-slim-bookworm

RUN groupadd --system app \
    && useradd --system --gid app --no-create-home app

COPY --chown=app:app mock_common.py mercadopago_mock.py paypal_mock.py /app/

USER app

WORKDIR /app

EXPOSE 8000

# Compose selects the provider: mercadopago_mock.py or paypal_mock.py.
CMD ["python", "/app/mercadopago_mock.py"]
