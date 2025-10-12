FROM node:18-alpine AS builder

WORKDIR /app

COPY package*.json ./
COPY tsconfig.json ./

RUN npm ci && \
    npm cache clean --force

COPY src/ ./src/

RUN npm run build

FROM node:18-alpine AS production

RUN apk add --no-cache \
    dumb-init \
    tzdata && \
    addgroup -g 1001 -S nodejs && \
    adduser -S botuser -u 1001

WORKDIR /app
RUN mkdir -p logs && \
    chown -R botuser:nodejs /app

COPY --from=builder --chown=botuser:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=botuser:nodejs /app/dist ./dist
COPY --from=builder --chown=botuser:nodejs /app/package*.json ./

COPY --chown=botuser:nodejs .env-example ./.env

ENV NODE_ENV=production
ENV TZ=UTC
ENV LOG_LEVEL=warning

EXPOSE 3000
USER botuser

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/server.js", "start", "--daemon"]
