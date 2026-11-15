# 每日 · 体验版镜像
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# 构建时下载景深模型（约 73MB），放进镜像，网页从本站加载
RUN npm run build && npm prune --omit=dev
ENV NODE_ENV=production PORT=3000 MEIRI_DATA=/app/data MEIRI_TRUST_PROXY=1
# 数据库和照片都在这里，部署时要挂一块持久化磁盘到 /app/data
VOLUME /app/data
EXPOSE 3000
CMD ["node", "server/index.js"]
