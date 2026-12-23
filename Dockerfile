# ============================================================
# Chlenix 2 Frontend — React + Vite → Nginx (multi-stage)
# Контекст сборки: корень репозитория
# ============================================================
ARG NPM_REGISTRY=https://registry.npmjs.org
ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG NO_PROXY

FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json .npmrc ./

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

COPY vite.config.js tsconfig.json index.html ./
COPY nginx.conf ./
COPY apps/web ./apps/web

ARG VITE_API_URL=/api
ENV VITE_API_URL=${VITE_API_URL}

RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
