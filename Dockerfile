# story-lite 构建（Next.js standalone，无原生依赖）
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# 运行
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=8777 HOSTNAME=0.0.0.0 DATA_DIR=/data
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/seeds ./seeds
COPY --from=builder /app/public ./public
EXPOSE 8777
VOLUME /data
CMD ["node", "server.js"]
