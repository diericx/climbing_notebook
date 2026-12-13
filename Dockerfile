FROM node:22-bookworm-slim AS build

# openssl: Prisma detects its engine target from the installed libssl.
# ca-certificates: sharp downloads its prebuilt libvips during npm ci.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json .

RUN npm ci

COPY . .
RUN npm run prisma-generate
RUN npm run build
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS run

# jemalloc curbs the native-memory fragmentation glibc's malloc shows with
# sharp/libvips; openssl is needed by the Prisma query engine.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjemalloc2 openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libjemalloc.so.2

ENV NODE_ENV=production

WORKDIR /app
COPY --from=build /app/build ./build
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
RUN ulimit -c unlimited
ENTRYPOINT ["node", "build"]
