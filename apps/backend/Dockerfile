# ============================================================
# Chlenix 2 Backend — Node.js 22 + Hono + Prisma (multi-stage)
# Контекст сборки: ./apps/backend (см. docker-compose.yml)
# ============================================================
ARG NPM_REGISTRY=https://registry.npmjs.org
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY

FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/

ARG NPM_REGISTRY
ENV npm_config_registry=${NPM_REGISTRY} \
    npm_config_progress=true \
    npm_config_fetch_retries=3 \
    npm_config_fetch_retry_maxtimeout=15000 \
    npm_config_fetch_timeout=60000
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY

RUN (npm ci --no-audit --no-fund || npm install --no-audit --no-fund)
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src/
RUN npm run build

# Canary: образ с битым клиентом должен падать на сборке, а не циклом рестартов
RUN node -e "const {PrismaClient}=require('@prisma/client'); console.log('OK', require('@prisma/client/package.json').version)"

# ---- Production stage: только prod-зависимости ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

ARG NPM_REGISTRY
ENV npm_config_registry=${NPM_REGISTRY} \
    npm_config_progress=true \
    npm_config_fetch_retries=3 \
    npm_config_fetch_retry_maxtimeout=15000 \
    npm_config_fetch_timeout=60000
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY

COPY package*.json ./
RUN (npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund)

# Сгенерированный Prisma Client из builder-слоя (в prod-слое CLI prisma недоступен)
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/dist ./dist

RUN node -e "try{const c=require('@prisma/client'); if(typeof c.PrismaClient!=='function'){console.error('PrismaClient not a function');process.exit(1)}}catch(e){console.error((e&&e.code||'')+' | '+(e&&e.message||e));process.exit(1)}; console.log('runtime @prisma/client OK')"

COPY entrypoint.sh wait-db.cjs /app/
RUN chmod +x /app/entrypoint.sh && mkdir -p /app/prisma/migrations

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:4000/api/health || exit 1

EXPOSE 4000
ENTRYPOINT ["/app/entrypoint.sh"]
