FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS web
WORKDIR /src/apps/web
COPY apps/web/package*.json ./
COPY apps/web/vendor/ ./vendor/
COPY packages/ui/package.json /src/packages/ui/
ENV npm_config_fetch_timeout=60000 npm_config_fetch_retries=5
RUN --mount=type=bind,source=scripts/fetch.sh,target=/fetch.sh \
    sh /fetch.sh retry npm ci --no-audit --no-fund
COPY apps/web/ ./
COPY packages/ui/ /src/packages/ui/
RUN npm run build

FROM golang:1.26.10-alpine@sha256:87c65a688975c0b1d4585d204874c45ca78354670e3a5f11368c5a492303d696 AS server
WORKDIR /src
COPY services/local/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.containerReplay=yes" -o /azaris .

FROM scratch
COPY --from=server /azaris /azaris
COPY --from=web /src/apps/web/dist /web
ENV AZARIS_WEB_DIR=/web
USER 65532:65532
EXPOSE 3210
ENTRYPOINT ["/azaris"]
