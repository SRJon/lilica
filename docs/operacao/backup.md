# Backup e restauração

O serviço `backup` copia o banco uma vez por dia. Ele cifra a cópia antes de gravar.

| Item | Valor |
|---|---|
| Horário | `LILICA_BACKUP_HORA`, em UTC. O padrão `06:00` são 3h em Brasília |
| Prazo | `LILICA_BACKUP_DIAS`. O padrão é 30 dias, no servidor e no destino externo |
| Cifra | `age`, com um par de chaves |
| Destino externo | qualquer serviço compatível com S3 |

O servidor guarda só a chave pública. Quem invade o servidor não lê as cópias.

**Sem a chave privada, nenhuma cópia abre.** Guarde duas cópias dela, em lugares diferentes.

## Preparar

1. Gere o par de chaves no seu computador, nunca no servidor:

   ```bash
   docker build -t lilica-backup:local infra/backup
   (umask 077 && docker run --rm --network none lilica-backup:local age-keygen > lilica-backup.chave)
   ```

2. Guarde o arquivo `lilica-backup.chave` no gerenciador de senhas e numa mídia fora do computador.
3. Copie a linha `public key` do arquivo, sem o prefixo. Grave o valor em `LILICA_BACKUP_CHAVE_PUBLICA`, no `.env` do servidor.
4. Crie um bucket privado e uma credencial que só alcança esse bucket.
5. Impeça que a credencial do servidor apague cópia recente. Um invasor teria o mesmo poder que ela:
   - o Cloudflare R2 não tem versionamento: crie uma trava (*bucket lock*) de 29 dias, um a menos que o prazo;
   - em outro serviço, ligue o versionamento.
6. Com versionamento, crie uma regra que apaga versão antiga depois de 30 dias. Sem ela, a cópia vencida continua guardada.
7. Preencha as variáveis `LILICA_BACKUP_S3_*` no `.env` do servidor.
8. Aplique a configuração:

   ```bash
   docker compose -f compose.prod.yml up -d --wait
   ```

O primeiro backup executa na subida. O serviço só fica saudável depois dele.

## Conferir

| Pergunta | Comando no servidor |
|---|---|
| O backup está em dia? | `docker compose -f compose.prod.yml ps backup` |
| O que falhou? | `docker compose -f compose.prod.yml logs backup` |
| Quais cópias existem? | `docker compose -f compose.prod.yml exec backup backup listar` |
| Como fazer um backup agora? | `docker compose -f compose.prod.yml exec backup backup agora` |

O serviço fica `unhealthy` quando passa 26 horas sem uma cópia completa. Depois de uma falha, ele tenta de novo a cada hora, sem acumular cópias no disco.

Uma vez por mês, prove que a cópia externa restaura. Execute no computador que guarda a chave privada:

```bash
scripts/operacao/conferir-backup.sh conferir.env
```

O arquivo `conferir.env` traz o caminho da chave em `LILICA_BACKUP_CHAVE_PRIVADA` e as mesmas variáveis `LILICA_BACKUP_S3_*`. Guarde esse arquivo fora do repositório. O script baixa a última cópia, restaura num banco descartável e compara os totais por tabela.

## Restaurar

A restauração só aceita banco vazio. Uma falha no meio deixa o banco vazio.

**A chave privada passa pelo servidor durante a restauração.** Use a pasta `/dev/shm`, que mora na memória. Apague a chave no fim.

1. No servidor, entre na pasta do Lilica. Num servidor novo, siga antes o manual de instalação até a primeira subida.
2. Suba só o banco. A API criaria as tabelas, e a restauração recusaria o banco:

   ```bash
   docker compose -f compose.prod.yml stop web api backup
   docker compose -f compose.prod.yml up -d --wait db
   ```

3. Liste as cópias e baixe a escolhida:

   ```bash
   docker compose -f compose.prod.yml run --rm --no-deps -T backup listar
   docker compose -f compose.prod.yml run --rm --no-deps -T backup ler <nome> > /dev/shm/copia
   ```

4. Se o banco atual tem dados, renomeie esse banco e crie um vazio. O banco antigo continua no servidor:

   ```bash
   docker compose -f compose.prod.yml exec db psql -U lilica -d postgres \
     -c 'ALTER DATABASE lilica RENAME TO lilica_antigo' -c 'CREATE DATABASE lilica'
   ```

5. Copie a chave privada para `/dev/shm/chave`, com permissão 600.
6. Restaure. O comando `read` recebe a senha do banco sem mostrar o texto:

   ```bash
   read -rs PGPASSWORD && export PGPASSWORD
   export LILICA_BACKUP_CHAVE_PRIVADA=/dev/shm/chave
   export LILICA_BACKUP_IMAGEM="$(docker compose -f compose.prod.yml config --images backup | grep backup)"
   ./restaurar.sh /dev/shm/copia postgres://lilica@db:5432/lilica
   ```

7. Leia os totais por tabela. O script já comparou esses números com os do momento do backup.
8. Apague a chave e a cópia, e suba tudo:

   ```bash
   rm /dev/shm/chave /dev/shm/copia && unset PGPASSWORD
   docker compose -f compose.prod.yml up -d --wait
   ```

9. Entre no app e confira o último registro.
10. Depois de alguns dias, remova o banco `lilica_antigo`.
