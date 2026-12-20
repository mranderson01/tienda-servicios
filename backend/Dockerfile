FROM node:24-alpine

RUN addgroup -S appgroup && adduser -S appuser -G appgroup
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY --chown=appuser:appgroup . ./
USER appuser

EXPOSE 3000
CMD ["node", "server.js"]