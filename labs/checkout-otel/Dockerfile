FROM node:22.23.5-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run typecheck
USER node
CMD ["node", "--import", "tsx", "src/service.ts"]
