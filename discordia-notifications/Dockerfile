# syntax=docker/dockerfile:1.7

FROM eclipse-temurin:25.0.4_7-jdk-alpine-3.23 AS builder

WORKDIR /workspace

COPY gradlew settings.gradle.kts build.gradle.kts ./
COPY gradle ./gradle

RUN chmod +x gradlew && ./gradlew dependencies --no-daemon

COPY src ./src

RUN ./gradlew bootJar --no-daemon \
    && cp "$(find build/libs -maxdepth 1 -name '*.jar' ! -name '*-plain.jar' -print -quit)" /workspace/application.jar

FROM eclipse-temurin:25.0.4_7-jre-alpine-3.23 AS runtime

WORKDIR /app

RUN apk add --no-cache curl \
    && addgroup -S spring \
    && adduser -S spring -G spring

COPY --from=builder --chown=spring:spring /workspace/application.jar /app/application.jar
COPY --chown=spring:spring scripts/render-migrate.sh /app/scripts/render-migrate.sh
COPY --chown=spring:spring scripts/entrypoint.sh /app/entrypoint.sh

RUN chmod 0755 /app/scripts/render-migrate.sh /app/entrypoint.sh

USER spring:spring

ENV PORT=8080

EXPOSE 8080

ENTRYPOINT ["/app/entrypoint.sh"]
