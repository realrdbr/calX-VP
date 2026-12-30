# Multi-stage Dockerfile for calle Jahrgangskalender
FROM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

# Production Runner
FROM node:22-bookworm-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV ORT_DISABLE_TELEMETRY=1

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
COPY --from=builder /app/icons ./icons
COPY --from=builder /app/server ./server

EXPOSE 3000

CMD ["node", "dist/server.cjs"]
