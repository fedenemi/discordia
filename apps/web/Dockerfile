# syntax=docker/dockerfile:1.7
FROM node:22.22.3-alpine3.23 AS builder
RUN npm install --global npm@11.19.0
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY scripts/apply-npm-security-patches.mjs scripts/npm-security-patches.mjs scripts/native-picker-patches.mjs scripts/
COPY scripts/rolePermissionEditor.contract.ts scripts/
RUN --mount=type=cache,target=/root/.npm npm ci
COPY apps/web apps/web
COPY packages/shared packages/shared
# Web typechecks its tests, including the shared two-platform test helpers.
COPY scripts/memberRolesPanel.contract.ts scripts/memberRolesPanel.fixtures.ts scripts/ownershipTransferPanel.contract.ts scripts/ownershipTransferPanel.fixtures.ts scripts/
ARG VITE_GOOGLE_CLIENT_ID
ENV VITE_GOOGLE_CLIENT_ID=${VITE_GOOGLE_CLIENT_ID}
ARG VITE_API_BASE_URL
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
# Optional public Firebase Web app configuration; any empty value hides Web push.
ARG VITE_FIREBASE_API_KEY
ENV VITE_FIREBASE_API_KEY=${VITE_FIREBASE_API_KEY}
ARG VITE_FIREBASE_PROJECT_ID
ENV VITE_FIREBASE_PROJECT_ID=${VITE_FIREBASE_PROJECT_ID}
ARG VITE_FIREBASE_MESSAGING_SENDER_ID
ENV VITE_FIREBASE_MESSAGING_SENDER_ID=${VITE_FIREBASE_MESSAGING_SENDER_ID}
ARG VITE_FIREBASE_APP_ID
ENV VITE_FIREBASE_APP_ID=${VITE_FIREBASE_APP_ID}
ARG VITE_FIREBASE_VAPID_KEY
ENV VITE_FIREBASE_VAPID_KEY=${VITE_FIREBASE_VAPID_KEY}
RUN npm run build:web

FROM nginxinc/nginx-unprivileged:1.31.0-alpine3.23 AS runtime
ENV PORT=8080
COPY apps/web/deploy/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=builder --chown=101:101 /app/apps/web/dist /usr/share/nginx/html
USER 101
EXPOSE 8080
