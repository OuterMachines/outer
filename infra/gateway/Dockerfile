# check=skip=SecretsUsedInArgOrEnv
ARG BUN_IMAGE=oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
ARG UBUNTU_IMAGE=ubuntu:24.04@sha256:fe81560990fae86dc4743202b2cb4d3df98d0bcf949173cecef15ce1127ef852

ARG OUTER_GATEWAY_RUNTIME_BASE=bare-runtime

FROM ${UBUNTU_IMAGE} AS git-build

ADD --checksum=sha256:7e3e6c36decbd8f1eedd14d42db6674be03671c2204864befa2a41756c5c8fc4 https://www.kernel.org/pub/software/scm/git/git-2.50.1.tar.xz /tmp/git.tar.xz

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates gcc gettext libcurl4-openssl-dev libexpat1-dev libssl-dev make perl xz-utils zlib1g-dev \
  && mkdir /tmp/git-source \
  && tar -xJf /tmp/git.tar.xz --strip-components=1 -C /tmp/git-source \
  && make -C /tmp/git-source -j2 prefix=/usr/local NO_TCLTK=YesPlease all \
  && make -C /tmp/git-source prefix=/usr/local NO_TCLTK=YesPlease install \
  && install -D -m 0644 /tmp/git-source/COPYING /usr/local/share/doc/git/COPYING

FROM ${UBUNTU_IMAGE} AS git-runtime
ARG TARGETARCH

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates libcurl4t64 libexpat1 openssh-client perl zlib1g \
  && rm -rf /var/lib/apt/lists/*

COPY --from=git-build /usr/local/ /usr/local/

RUN test "$(git --version)" = "git version 2.50.1" \
  && test "$(git --exec-path)" = "/usr/local/libexec/git-core" \
  && test -d /usr/local/share/git-core/templates \
  && install -d -m 0755 /usr/share/outer/image-facts \
  && find -L /usr/local -type f | LC_ALL=C sort | xargs sha256sum > /usr/share/outer/image-facts/git.files.sha256 \
  && manifest_sha256="$(sha256sum /usr/share/outer/image-facts/git.files.sha256 | cut -d ' ' -f 1)" \
  && case "${TARGETARCH}" in amd64) git_architecture=x64 ;; arm64) git_architecture=arm64 ;; *) exit 64 ;; esac \
  && printf '{"schemaVersion":"outer.computer-image-git.v1","packId":"outer.git","version":"2.50.1","platform":"linux","architecture":"%s","sourceSha256":"sha256:7e3e6c36decbd8f1eedd14d42db6674be03671c2204864befa2a41756c5c8fc4","entrypoint":"/usr/local/bin/git","execPath":"/usr/local/libexec/git-core","templatePath":"/usr/local/share/git-core/templates","filesSha256":"sha256:%s"}\n' "$git_architecture" "$manifest_sha256" > /usr/share/outer/image-facts/git.json

FROM golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS go

FROM ${BUN_IMAGE} AS build
ARG TARGETARCH

WORKDIR /repo

COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:${PATH}

ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY . .

RUN bun run --bun setup --frozen-lockfile --ignore-scripts
RUN bun x --bun turbo run build \
  --filter=@outer/distro^... \
  --filter=@outer/web \
  --concurrency=1
RUN bun scripts/prepare-product-plugin-artifacts.mjs products/outer/distribution.json .
ARG OUTER_RELEASE_VERSION
ARG OUTER_SOURCE_REVISION
RUN : "${OUTER_RELEASE_VERSION:?set the build argument OUTER_RELEASE_VERSION to the version of the release this image is}" \
  && product_version="$(bun -p "require('./package.json').version")" \
  && if [ "${OUTER_RELEASE_VERSION}" != "${product_version}" ]; then echo "OUTER_RELEASE_VERSION ${OUTER_RELEASE_VERSION} is not the product's version ${product_version}; build the image with OUTER_RELEASE_VERSION=${product_version}." >&2; exit 64; fi \
  && case "${TARGETARCH}" in \
    amd64) gateway_target="bun-linux-x64" ;; \
    arm64) gateway_target="bun-linux-arm64" ;; \
    *) echo "Unsupported Gateway image architecture ${TARGETARCH}" >&2; exit 64 ;; \
  esac \
  && bun products/outer/scripts/build-hosted-gateway.mjs \
      --release-version "${OUTER_RELEASE_VERSION}" \
      --target "${gateway_target}" \
      --output-root /tmp/outer-gateway-release

FROM ${UBUNTU_IMAGE} AS certificates

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' ca-certificates)" ge 20261130 \
  && rm -rf /var/lib/apt/lists/*

FROM ${UBUNTU_IMAGE} AS bare-runtime

FROM ${OUTER_GATEWAY_RUNTIME_BASE} AS runtime
ARG TARGETARCH

RUN apt-get update \
  && apt-get install -y --no-install-recommends bubblewrap procps \
  && rm -rf /var/lib/apt/lists/* \
  && test -x /usr/bin/bwrap \
  && test -x /usr/bin/nsenter \
  && test -x /bin/ps \
  && groupadd --gid 10001 outer \
  && useradd --uid 10001 --gid outer --home-dir /var/lib/outer --no-create-home --shell /usr/sbin/nologin outer \
  && mkdir -p /opt/outer/release /var/lib/outer \
  && install -d -m 0755 /etc/outer \
  && install -d -o outer -g outer -m 0700 /run/outer-front \
  && case "${TARGETARCH}" in \
    amd64) gateway_target="bun-linux-x64" ;; \
    arm64) gateway_target="bun-linux-arm64" ;; \
    *) echo "Unsupported Gateway image architecture ${TARGETARCH}" >&2; exit 64 ;; \
  esac \
  && ln -s "/opt/outer/release/targets/${gateway_target}" /opt/outer/gateway \
  && chown -R outer:outer /var/lib/outer

COPY --from=certificates /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build --chown=0:0 /tmp/outer-gateway-release/ /opt/outer/release/
RUN chmod -R go-w /opt/outer/release
COPY --chmod=0755 infra/gateway/gateway-entrypoint.sh /usr/local/bin/outer-gateway-entrypoint
COPY --chmod=0755 infra/gateway/gateway-init.sh /usr/local/bin/outer-gateway-init
COPY --chmod=0755 infra/gateway/gateway-ready.sh /usr/local/bin/outer-gateway-ready
COPY --chmod=0755 infra/gateway/gateway-network.sh /usr/local/bin/outer-gateway-network
COPY --chmod=0755 infra/gateway/gateway-update.sh /usr/local/bin/outer-gateway-update

RUN test -s /etc/ssl/certs/ca-certificates.crt

ENV OUTER_BOOT_ENV_CONTRACT=hosted
ENV OUTER_GATEWAY_HOST=127.0.0.1
ENV OUTER_GATEWAY_PORT=4040
ENV OUTER_RUNTIME_ROOT=/var/lib/outer
ENV OUTER_SHARED_DATA_DIR=/var/lib/outer/data
ENV OUTER_GATEWAY_SQLITE_PATH=/var/lib/outer/gateway.sqlite
ENV OUTER_SECRET_STORE_BACKEND=wrapped-encrypted-file
ENV OUTER_NETWORK_OPTION_SPOOL=/var/lib/outer/network-options
ENV OUTER_PROCESS_NAME=OuterGateway
ENV OUTER_BACKUP_INTERVAL_MINUTES=60
ENV OUTER_BACKUP_RETAIN_COUNT=24
ENV OUTER_BACKUP_ROOT=/var/lib/outer/backups

WORKDIR /opt/outer/gateway

VOLUME ["/var/lib/outer"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5m --retries=5 \
  CMD ["/usr/local/bin/outer-gateway-ready"]

ENTRYPOINT ["/usr/local/bin/outer-gateway-entrypoint", "/exe.dev/setup", "/etc/outer/gateway.env", "/opt/outer/gateway/bin/outer"]
CMD ["serve"]
