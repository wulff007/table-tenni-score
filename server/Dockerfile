FROM node:24.22.3-alpine
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN NODE_OPTIONS=--max-old-space-size=64 npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server/main.mjs server/store.mjs ./
COPY score.mjs match-actions.mjs app.mjs room-client.mjs room-ui.mjs room-scanner.mjs room-config.mjs index.html style.css sw.js manifest.webmanifest icon-192.png icon-512.png /app/
COPY fonts/manrope.ttf /app/fonts/manrope.ttf
COPY vendor/qrcode.mjs vendor/qrcode-LICENSE.txt vendor/jsqr.mjs vendor/jsqr-LICENSE.txt /app/vendor/
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3017
CMD ["node", "main.mjs"]
