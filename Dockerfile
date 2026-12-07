FROM node:22-bookworm-slim

# System dependencies:
# - ffmpeg: audio/video transcoding for Discord voice
# - python3 + ca-certificates + curl: runtime for multi-arch yt-dlp zipapp
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        ffmpeg \
        python3 \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && yt-dlp --js-runtimes node --remote-components ejs:github --version \
    && ffmpeg -version | head -n 1

WORKDIR /app

# Install production Node.js dependencies first for Docker layer caching
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy bot source code
COPY scripts ./scripts
COPY src ./src

# Pre-create bin and yt-dlp cache dirs owned by non-root user (so ejs:github solver caches cleanly)
RUN mkdir -p /app/bin /home/node/.cache/yt-dlp \
    && chown -R node:node /app /home/node/.cache

ENV NODE_ENV=production \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    YTDLP_PATH=/usr/local/bin/yt-dlp

USER node

CMD ["node", "src/index.js"]
