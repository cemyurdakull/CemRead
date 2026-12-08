# Lightweight cross-platform Docker image for CemRead - ReadLikeCem (Linux, macOS, Windows, NAS)
FROM node:22-slim

WORKDIR /app

# Install only production runtime dependencies (mupdf + pdfjs-dist, no Electron bloat!)
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY config.default.json ./
COPY Ornek-Belge.pdf ./
COPY assets ./assets
COPY src/main/pdfEngine.mjs ./src/main/pdfEngine.mjs
COPY src/main/epubEngine.mjs ./src/main/epubEngine.mjs
COPY src/main/aiAndDictService.mjs ./src/main/aiAndDictService.mjs
COPY src/main/ocrService.mjs ./src/main/ocrService.mjs
COPY src/renderer ./src/renderer
COPY src/server ./src/server

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3847 \
    CEMREAD_DATA_DIR=/data \
    CEMREAD_CONFIG_PATH=/data/config.json

RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 3847

VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3847/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server/webServer.mjs"]
