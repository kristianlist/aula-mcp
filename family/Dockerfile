# Aula for a family chat. Build from the repository root:
#   docker build -f family/Dockerfile -t aula-family .
FROM oven/bun:1.3-debian AS bun

FROM node:24-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN npm install -g pnpm@11.1.3
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
  && bun build packages/mcp-server/src/family/server.ts --target=bun --outdir=/out

# The server is one file. (The PDF tool isn't among the family tools, so its
# native parts aren't needed.)
FROM oven/bun:1.3-slim
WORKDIR /app
COPY --from=build /out/server.js .
RUN install -d -o bun -g bun -m 700 /data
USER bun
ENV NODE_ENV=production AULA_FAMILY_DIR=/data
VOLUME /data
EXPOSE 7879
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:7879/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["bun", "server.js"]
