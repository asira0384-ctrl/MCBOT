# ---- ビルド ----
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*

# 声の照合モデル（約28MB）。中身が変わっていないかも確認する
RUN mkdir -p models \
 && curl -fsSL --retry 3 -o models/speaker.onnx \
    https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx \
 && echo "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b  models/speaker.onnx" | sha256sum -c -

COPY package.json package-lock.json ./
# 部品は全部ビルド済みのものが入っているので、インストール時のスクリプト（ソースからの作り直し）は不要
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

# ---- 実行 ----
FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production DATA_DIR=/data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/models ./models
COPY --from=build /app/dist ./dist
COPY knowledge ./knowledge
COPY package.json ./
CMD ["node", "dist/index.js"]
