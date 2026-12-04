# SyncFlow: imagem única para API e worker (o comando decide o papel).
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY packages packages
COPY apps apps
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production WEB_DIST=/app/apps/web/dist API_HOST=0.0.0.0
WORKDIR /app
COPY --from=build /app /app
USER node
EXPOSE 3333
CMD ["node", "apps/api/dist/server.js"]
