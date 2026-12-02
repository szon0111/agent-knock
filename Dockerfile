FROM oven/bun:1.3.6 AS web
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY shared/package.json shared/
COPY agents/sender/package.json agents/sender/
COPY web/package.json web/
RUN bun install --frozen-lockfile
COPY shared shared
COPY web web
# The public repository, shown as "Read the code" and the document links on the overview page.
ARG VITE_REPO_URL="https://github.com/szon0111/agent-knock"
ENV VITE_REPO_URL=$VITE_REPO_URL
RUN cd web && bun run build

FROM oven/bun:1.3.6
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY shared/package.json shared/
COPY agents/sender/package.json agents/sender/
COPY web/package.json web/
RUN bun install --frozen-lockfile --production
COPY shared shared
COPY server server
COPY --from=web /app/web/dist web/dist
# The source commit, shown by /api/health. Deploy with: fly deploy --build-arg GIT_COMMIT=$(git rev-parse --short HEAD)
ARG GIT_COMMIT=""
ENV GIT_COMMIT=$GIT_COMMIT
ENV PORT=3000
ENV WEB_DIST=/app/web/dist
EXPOSE 3000
CMD ["bun", "server/src/index.ts"]
