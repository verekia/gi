FROM oven/bun:1.4.4-alpine AS builder

WORKDIR /app

COPY package.json bun.lock ./

# https://github.com/oven-sh/bun/issues/4938
RUN echo 'net.ipv6.conf.all.disable_ipv6 = 1' >> /etc/sysctl.conf || true

RUN bun install --frozen-lockfile --ignore-scripts

COPY . .

RUN bun run build && test -s out/scenes/sponza-v1.rcz && test -s out/scenes/bistro-v1.rcz && \
    for scene in citadel arcade room wells sponza bistro; do test -s "out/apv/$scene-v1.bin" || exit 1; done

# Production stage

FROM verekia/nginx-brotli:1.30.7

COPY nginx.conf /etc/nginx/conf.d/default.conf

COPY --from=builder /app/out /usr/share/nginx/html

EXPOSE 80
