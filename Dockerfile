FROM oven/bun:1.3.6
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
RUN bun install --frozen-lockfile --production
COPY server server
ENV PORT=3000
EXPOSE 3000
CMD ["bun", "server/src/index.ts"]
