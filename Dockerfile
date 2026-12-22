FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY src/ ./src/
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["node","src/main.mjs"]
