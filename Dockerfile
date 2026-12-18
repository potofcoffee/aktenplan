FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --dangerously-allow-all-scripts
COPY tsconfig.json tsconfig.lint.json ./
COPY src ./src
COPY public/app.css ./public/app.css
RUN npm run build

FROM base AS production-dependencies
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --omit=dev --dangerously-allow-all-scripts && npm cache clean --force

FROM base AS runtime
ENV NODE_ENV=production
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends age dumb-init git openssh-client ca-certificates && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx && groupadd --system aktenplan && useradd --system --gid aktenplan --home-dir /app aktenplan && mkdir -p /var/lib/aktenplan && chown aktenplan:aktenplan /var/lib/aktenplan
COPY --from=production-dependencies --chown=aktenplan:aktenplan /app/node_modules ./node_modules
COPY --from=build --chown=aktenplan:aktenplan /app/dist ./dist
COPY --from=build --chown=aktenplan:aktenplan /app/public ./public
USER aktenplan
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/dumb-init", "--"]
CMD ["node", "dist/server.js"]
