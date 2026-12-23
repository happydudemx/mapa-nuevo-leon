FROM node:22-slim
WORKDIR /app
COPY . .
ENV DATA_DIR=/data
EXPOSE 3000
ENTRYPOINT ["sh", "/app/arranque.sh"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
