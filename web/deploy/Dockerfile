FROM public.ecr.aws/docker/library/node:22-alpine
WORKDIR /app
COPY storage-adapter/rainyun-s3.cjs storage-adapter/web-cloud-storage.cjs ./storage-adapter/
COPY deploy/server-prod.cjs ./deploy/
COPY moli-web/dist ./dist
ENV NODE_ENV=production PORT=8790 MOLI_DIST_DIR=/app/dist MOLI_STORAGE_SECRET_FILE=/run/secrets/storage.env
USER node
EXPOSE 8790
HEALTHCHECK --interval=20s --timeout=5s --start-period=5s CMD node -e "fetch('http://127.0.0.1:8790/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "deploy/server-prod.cjs"]
