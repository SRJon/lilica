# Backup do banco. A base é a mesma do serviço db, para o pg_dump ter a versão dele.
FROM postgres:17.11-alpine@sha256:3540c0362c809df084ffac0ae69fe794515f9de92692f02178bcdce0ef0302ac
RUN apk add --no-cache age rclone \
  && install -d -o postgres -g postgres -m 755 /backups
COPY backup.sh /usr/local/bin/backup
USER postgres
ENV HOME=/tmp
# start-period: o primeiro backup executa na subida.
HEALTHCHECK --interval=60s --timeout=5s --start-period=60s --retries=3 CMD ["backup", "saude"]
ENTRYPOINT ["backup"]
CMD ["diario"]
