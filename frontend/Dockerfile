# LuminaRead web UI. /api/* is proxied to LUMINA_API_URL (fixed at build time by Next).
FROM node:22-slim AS build
ARG LUMINA_API_URL=http://backend:8000
ENV LUMINA_API_URL=$LUMINA_API_URL NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /app ./
EXPOSE 3000
CMD ["npx", "next", "start", "--port", "3000", "--hostname", "0.0.0.0"]
