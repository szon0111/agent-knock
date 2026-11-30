FROM oven/bun:1.3.6
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY shared/package.json shared/
COPY agents/sender/package.json agents/sender/
RUN bun install --frozen-lockfile --production
COPY shared shared
COPY server server
ENV PORT=3000
EXPOSE 3000
CMD ["bun", "server/src/index.ts"]
