# Runs the ops server (faucet, relayer, /state) and the crank in one container.
# Only ops/ plus the IDL and deployment addresses are copied; the Rust program and app are not.
FROM node:22-slim
WORKDIR /app
COPY idl ./idl
COPY deployments ./deployments
COPY ops/package.json ops/package-lock.json ./ops/
RUN cd ops && npm ci --omit=dev && npm cache clean --force
COPY ops ./ops
ENV NODE_ENV=production
CMD ["node", "ops/start.mjs"]
