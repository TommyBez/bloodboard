FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates clang-16 curl git libc6-dev && rm -rf /var/lib/apt/lists/*
ENV BLOOD_CC=clang-16 BLOOD_CPU=generic
WORKDIR /app
COPY workspace.blood ./
COPY scripts/blood scripts/blood
RUN scripts/blood --version
COPY . .
ARG APP=console
RUN scripts/build "$APP"

FROM node:24.15.0-bookworm-slim AS sdk
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')" --ignore-scripts --no-audit --no-fund \
    && pnpm install --frozen-lockfile --prod --ignore-scripts

# Only bundled, synthetic example data is included. Mount or supply your own
# files at runtime, outside the build context.
FROM debian:bookworm-slim AS native
WORKDIR /app
ARG APP=console
ENV BLOODBOARD_APP=$APP BLOODBOARD_MODE=json BLOODBOARD_WRITE=0 PORT=8080
COPY --from=build /app/.build/$APP .build/$APP
COPY --from=build /app/.build/$APP.css .build/$APP.css
COPY app/logo.svg app/logo.svg
COPY examples/board.json examples/
COPY runtime/*.css runtime/*.svg runtime/live.js runtime/
COPY scripts/start-container ./start
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/app/start"]

FROM node:24.15.0-bookworm-slim AS dashboard
WORKDIR /app
ARG APP=console
ENV BLOODBOARD_APP=$APP BLOODBOARD_MODE=json BLOODBOARD_WRITE=0 PORT=8080
COPY --from=native /app ./
COPY --from=sdk /app/node_modules node_modules/
COPY runtime/vercel.mjs runtime/
USER node
EXPOSE 8080
ENTRYPOINT ["/app/start"]
