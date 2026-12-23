# Push com o Firebase

O push é opcional. Sem a credencial, a API sobe e não envia aviso. A tela Hoje mostra a dose atrasada mesmo assim.

O texto do aviso nunca traz nome de remédio nem de pessoa.

## O que cada peça usa

| Peça | O que recebe | Sigilo |
|---|---|---|
| API | JSON da conta de serviço | **segredo** |
| Web | variáveis `EXPO_PUBLIC_FIREBASE_*` | público |
| APK | `google-services.json` | público, mas fora do repositório |

## Criar o projeto

1. Crie um projeto no console do Firebase, sem o Google Analytics. O app guarda dado de saúde, e não envia medição de uso.
2. Adicione um app Android com o pacote `io.github.srjon.lilica`. Baixe o `google-services.json`.
3. Adicione um app Web. Anote a configuração dele.
4. Em *Cloud Messaging*, gere o par de chaves da web. Anote a chave pública, chamada VAPID.

## Credencial da API

1. No console do Google Cloud, crie uma conta de serviço no mesmo projeto.
2. Dê a ela só o papel `Firebase Cloud Messaging API Admin`. Não use a conta padrão do Firebase, que alcança o projeto inteiro.
3. Gere uma chave JSON dessa conta.
4. Copie o arquivo para o servidor. A API executa com o uid 10001, e só ele lê o arquivo:

   ```bash
   sudo install -o 10001 -g 10001 -m 400 <arquivo>.json /opt/lilica/fcm.json
   ```

5. Apague o arquivo do seu computador.
6. Grave o caminho no `.env` do servidor:

   ```bash
   LILICA_FCM_CREDENCIAL=/opt/lilica/fcm.json
   ```

7. Recrie a API com `docker compose -f compose.prod.yml up -d --wait api`.

O Compose monta o arquivo como somente leitura. Ele define `FCM_CREDENCIAL_ARQUIVO` dentro do container, com o caminho do arquivo montado.

## Configuração da web

Crie estas variáveis do repositório no GitHub. O workflow `deploy` as coloca na imagem da web:

| Variável | Campo do Firebase |
|---|---|
| `EXPO_PUBLIC_FIREBASE_API_KEY` | `apiKey` |
| `EXPO_PUBLIC_FIREBASE_PROJECT_ID` | `projectId` |
| `EXPO_PUBLIC_FIREBASE_SENDER_ID` | `messagingSenderId` |
| `EXPO_PUBLIC_FIREBASE_APP_ID` | `appId` |
| `EXPO_PUBLIC_FIREBASE_VAPID` | chave pública do par da web |

No console do Google Cloud, restrinja a chave `apiKey` ao endereço do app e às APIs do Firebase.

## Configuração do APK

O `google-services.json` vira o segredo `GOOGLE_SERVICES_JSON`. Veja [apk.md](apk.md).

## Trocar a credencial

1. Gere uma chave nova na mesma conta de serviço.
2. Repita os passos 4 a 7 da credencial da API.
3. Apague a chave antiga no console do Google Cloud.
