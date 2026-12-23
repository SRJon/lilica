# Instalação e atualização do servidor

O servidor executa web, API, banco e backup com o Docker Compose. O Nginx do servidor cuida do TLS.

Este manual usa `/opt/lilica` como pasta. Troque pelo caminho que você escolher.

## Antes de começar

| Item | Exigência |
|---|---|
| Docker | versão com `docker compose` |
| Nginx | instalado no servidor |
| Certificado | já emitido para o domínio |
| DNS | o nome aponta para o servidor |
| Backup | par de chaves pronto. Veja [backup.md](backup.md) |
| Push | credencial do Firebase, opcional. Veja [firebase.md](firebase.md) |

Meça a memória antes da primeira subida:

```bash
free -m
docker stats --no-stream
```

Os limites do Compose somam 896 MB. **Pare se a coluna `available` do `free -m` mostrar menos que isso.** Os outros serviços do servidor perderiam memória.

## Preparar o servidor

O script `infra/servidor/preparar.sh` faz esta parte. Ele cria o swap, o usuário do deploy, a pasta com o `.env` e o site no Nginx. Se o Nginx recusa o site, a configuração anterior volta.

1. Gere, no seu computador e fora do repositório, um par de chaves SSH só para o deploy.
2. Copie `infra/.env.example` para um arquivo fora do repositório.
3. Preencha `LILICA_DB_SENHA`, `LILICA_URL_PUBLICA` e `LILICA_BACKUP_CHAVE_PUBLICA`. As linhas de imagem ficam vazias.
4. Escreva o arquivo de respostas. O começo do script lista cada campo.
5. Copie para o servidor o script, o `lilica.conf.exemplo`, as respostas, a chave pública e o `.env`.
6. Execute:

   ```bash
   sudo ./preparar.sh respostas.env
   ```

7. Apague a cópia desses arquivos no servidor.

O usuário do deploy fica no grupo `docker`. Esse grupo equivale a root, então a chave dele vale o servidor inteiro.

O certificado precisa existir antes. Atrás do proxy da Cloudflare, use um *Origin Certificate* e o modo *Full (strict)*. Sem a Cloudflare, emita com o certbot e use `--deploy-hook "systemctl reload nginx"`.

O exemplo desliga o log de acesso desse site. **Não ligue esse log.** Ele gravaria o código do convite e o nome do remédio buscado. O container da web já registra cada pedido sem os dois.

## Preparar o GitHub

**O log do Actions é público, como o repositório.**

Endereço, usuário e pasta do servidor só entram como segredo, que o log esconde.

1. Crie o ambiente `producao` em *Settings*, *Environments*.
2. Exija a sua aprovação e aceite só a branch `main`.
3. Grave os segredos nesse ambiente:

   | Segredo | Conteúdo |
   |---|---|
   | `SERVIDOR_ENDERECO` | endereço do servidor |
   | `SERVIDOR_USUARIO` | usuário do deploy |
   | `SERVIDOR_CHAVE_SSH` | chave privada SSH desse usuário |
   | `SERVIDOR_IDENTIDADE` | linha do `known_hosts` do servidor |
   | `SERVIDOR_PASTA` | a pasta escolhida |
   | `LILICA_URL` | endereço público do app, sem caminho |

4. Obtenha a `SERVIDOR_IDENTIDADE` pelo seu próprio `known_hosts`, com `ssh-keygen -F <endereco>`. Esse servidor você já confirmou.
5. Crie as variáveis `EXPO_PUBLIC_FIREBASE_*` se a web for enviar push.
6. Com o servidor pronto, crie a variável `DEPLOY_ATIVO` com o valor `true`. Sem ela, o push na `main` só testa.

## Primeira subida

Acione o workflow `deploy` em *Actions*, na branch `main`, e aprove o job `servidor`. A API cria as tabelas quando sobe.

As imagens ficam em pacotes privados. O workflow entrega ao servidor um token que vale só durante o job.

## Primeira conta

O responsável nasce por um comando no servidor. A senha entra pela entrada padrão, sem aparecer no histórico do shell. Ela tem de 8 a 200 caracteres. O terminal não mostra nada enquanto você digita:

```bash
cd /opt/lilica
IFS= read -rs SENHA
printf '%s' "$SENHA" | docker compose -f compose.prod.yml exec -T api \
  api criar-responsavel --telefone <telefone> --nome '<nome>' --paciente '<nome da pessoa cuidada>'
unset SENHA
```

As cuidadoras entram por convite, criado na tela Equipe.

Para trocar a senha de quem a perdeu, ou corrigir uma digitada errado:

```bash
cd /opt/lilica
IFS= read -rs SENHA
printf '%s' "$SENHA" | docker compose -f compose.prod.yml exec -T api \
  api redefinir-senha --telefone <telefone>
unset SENHA
```

As sessões antigas dessa conta caem.

## Atualizar

1. Envie o código para a `main` e aprove o job `servidor`. O workflow `deploy` testa, publica as imagens com a tag do commit e troca as que estão em uso.
2. Antes da troca, o servidor faz um backup. Se o backup falha, a troca não ocorre, e nada muda.
3. No fim, o workflow confere o app dentro do servidor, direto no Nginx.

O proxy da Cloudflare pode barrar pedido de datacenter, e por isso o workflow não usa o endereço público. Na Cloudflare, ajuste *Minimum TLS Version* para 1.2.

Para conferir o caminho completo, no seu computador:

```bash
LILICA_URL=https://<endereco> scripts/operacao/conferir-producao.sh
```

## Voltar à versão anterior

```bash
cd /opt/lilica
./implantar.sh --voltar
```

Depois de uma troca que falhou, o comando volta à última versão que funcionou. Depois de uma troca boa, ele volta à versão anterior. A volta segue mesmo quando o backup falha.

**O comando não desfaz migração do banco.** A versão antiga pode não funcionar com tabelas novas. Nesse caso, restaure o backup feito antes da troca. Veja [backup.md](backup.md).

## Quando algo falha

| Sintoma | Primeiro passo |
|---|---|
| serviço `unhealthy` | `docker compose -f compose.prod.yml logs --tail 50 <servico>` |
| a web responde 502 em `/api` | veja o log da `api`. O Nginx registra só o status |
| a API não sobe | o log cita o nome da variável que falta |
| o push não sai | veja [firebase.md](firebase.md) |
| o deploy para no backup | corrija o `.env` e execute `docker compose -f compose.prod.yml up -d --wait backup`. Em último caso, execute o `implantar.sh` à mão com `LILICA_SEM_BACKUP=1` |
| disco cheio | `docker system df`. Remova as imagens antigas do Lilica com `docker image rm` |

O servidor tem outros serviços. Não use `docker system prune` nele.
