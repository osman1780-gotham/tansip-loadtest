FROM grafana/k6:latest AS k6bin
FROM node:20-alpine
COPY --from=k6bin /usr/bin/k6 /usr/local/bin/k6
WORKDIR /app
COPY app.js /app/app.js
COPY load.js /app/load.js
ENV K6_NO_USAGE_REPORT=true
ENV PORT=8080
EXPOSE 8080
CMD ["node", "/app/app.js"]
