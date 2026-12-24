FROM public.ecr.aws/docker/library/node:24-bookworm-slim AS inference
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-dev build-essential cmake ninja-build curl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/lumis
COPY model/chat/ai/inference/requirements.txt .
RUN python3 -m venv /opt/lumis/venv && \
    CMAKE_ARGS="-DGGML_NATIVE=OFF -DGGML_OPENMP=OFF" CMAKE_BUILD_PARALLEL_LEVEL=2 \
    /opt/lumis/venv/bin/pip install --no-cache-dir -r requirements.txt
RUN curl --fail --location --retry 3 --max-time 600 \
    "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/6dd44a1fb35d11b5d1b28902876ce3cc9e882d0e/qwen2.5-0.5b-instruct-q4_k_m.gguf" -o model.gguf && \
    echo "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db  model.gguf" | sha256sum -c -

FROM public.ecr.aws/docker/library/node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates python3 libstdc++6 && rm -rf /var/lib/apt/lists/*
COPY deploy/lumis/package.json deploy/lumis/package-lock.json ./
COPY scripts ./scripts
RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/" && npm ci --omit=dev --ignore-scripts && node scripts/prepare-raknet.js
COPY --from=inference /opt/lumis /opt/lumis
COPY src ./src
COPY model ./model
COPY desktop ./desktop
COPY desktop-native/descriptions-ja.h desktop-native/descriptions-detail.h desktop-native/main.cpp ./desktop-native/
COPY discord ./discord
COPY data/*.js ./data/
COPY web ./web
COPY vendor ./vendor
ENV NODE_ENV=production
EXPOSE 830
CMD ["node", "src/index.js"]
