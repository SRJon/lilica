# APK assinado

O workflow `build-android` gera o APK no GitHub Actions. Ele só executa por acionamento manual.

| Job | O que faz |
|---|---|
| `conferir` | Verifica a variável e os segredos, sem executar código das dependências |
| `construir` | Gera o APK com a assinatura de depuração, sem acesso à chave |
| `assinar` | Assina o APK com a chave da Lilica, numa máquina sem o código das dependências |

## Antes de começar

**Aviso:** a chave perdida não tem substituta. O Android só atualiza o app instalado quando a chave é a mesma. Sem ela, cada pessoa desinstala o app e instala outro.

**Aviso:** o GitHub não devolve um segredo gravado. O segredo não serve de cópia da chave.

**Cuidado:** o artefato de um repositório público fica disponível para qualquer conta do GitHub. O APK não leva segredo, mas mostra o endereço da API e a configuração pública do Firebase.

Você precisa de:

- `keytool`, que vem com o Java 17;
- `gh`, com login numa conta que administra o repositório;
- o `google-services.json` do projeto no Firebase, com o pacote `io.github.srjon.lilica`.

Execute os comandos na raiz do repositório, no Bash.

## 1. Gerar a chave

Crie a chave fora do repositório:

```bash
umask 077
mkdir -p ~/lilica-chave
keytool -genkeypair -v \
  -keystore ~/lilica-chave/lilica.keystore \
  -storetype PKCS12 \
  -alias chave-apk \
  -keyalg RSA -keysize 4096 \
  -validity 10000 \
  -dname 'CN=Lilica'
```

O `keytool` pergunta a senha. Use uma senha longa, criada pelo gerenciador de senhas. No formato PKCS12, a senha da chave é igual à senha do arquivo.

O alias não pode aparecer na `LILICA_URL`. O GitHub trata o alias como segredo e descarta o endereço que o contém.

O nome em `-dname` fica visível no APK. Não use nome de pessoa.

Anote a impressão SHA-256 do certificado:

```bash
keytool -list -v -keystore ~/lilica-chave/lilica.keystore -alias chave-apk
```

## 2. Guardar a cópia fora do GitHub

1. Guarde o `lilica.keystore` no gerenciador de senhas, como anexo.
2. Guarde no mesmo item a senha, o alias `chave-apk` e a impressão SHA-256.
3. Guarde uma segunda cópia do arquivo num disco cifrado, em outro lugar.
4. Abra cada cópia com o `keytool -list` do passo 1 e compare a impressão.

Não siga para o passo 3 sem as duas cópias.

## 3. Criar o ambiente

O workflow lê os segredos do ambiente `apk`:

```bash
gh api --method PUT 'repos/{owner}/{repo}/environments/apk'
```

Depois, abra **Settings > Environments > apk** no GitHub. Em **Deployment branches and tags**, permita só a `main`.

Sem essa restrição, quem escreve no repositório lê a chave com um workflow alterado.

Não ligue **Required reviewers**. Os três jobs usam o ambiente, então um acionamento pede três aprovações.

## 4. Gravar os segredos

| Segredo | Conteúdo |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | o `lilica.keystore`, em base64 |
| `ANDROID_KEYSTORE_SENHA` | a senha do arquivo |
| `ANDROID_CHAVE_ALIAS` | `chave-apk` |
| `ANDROID_CHAVE_SENHA` | a mesma senha do arquivo |
| `GOOGLE_SERVICES_JSON` | o `google-services.json`, em base64 |

Os arquivos vão direto para o `gh`, sem passar pela tela:

```bash
base64 < ~/lilica-chave/lilica.keystore | gh secret set ANDROID_KEYSTORE_BASE64 --env apk
base64 < ~/Downloads/google-services.json | gh secret set GOOGLE_SERVICES_JSON --env apk
```

Para os outros três, o `gh` pergunta o valor e não mostra o que você cola:

```bash
gh secret set ANDROID_KEYSTORE_SENHA --env apk
gh secret set ANDROID_CHAVE_ALIAS --env apk
gh secret set ANDROID_CHAVE_SENHA --env apk
```

Não use `--body` com senha. O valor fica no histórico do terminal.

## 5. Criar a variável

`LILICA_URL` é o endereço de produção. Ela começa com `https://` e não leva caminho:

```bash
gh variable set LILICA_URL --body 'https://<servidor>'
```

O build recebe esse valor em `EXPO_PUBLIC_API_URL`, sem a barra final. O app acrescenta `/api` a cada rota.

## 6. Acionar

O GitHub só mostra o acionamento manual quando o workflow está na branch padrão.

```bash
gh workflow run build-android.yml
gh run list --workflow build-android.yml --limit 1
gh run watch <id>
```

O job `conferir` falha com o nome da variável ou do segredo que falta.

O passo `Verificar a assinatura` compara o certificado do APK com o da chave gravada. Ele também mostra o certificado. Compare o SHA-256 com a impressão anotada no passo 1.

## 7. Instalar

**Cuidado:** não instale o artefato `NAO-INSTALAR-assinatura-de-depuracao`. Ele não tem a chave da Lilica, e a versão certa não atualiza esse app.

```bash
gh run download <id> --pattern 'lilica-*' --dir ~/lilica-apk
```

1. Envie o `lilica.apk` ao aparelho.
2. Abra o arquivo no aparelho.
3. Permita a instalação por essa origem, quando o Android perguntar.
4. Abra o app e entre com a sua conta.

Com o aparelho no cabo e a depuração USB ligada, o `adb install -r <arquivo>` também instala.

O artefato `lilica-<execução>-<tentativa>` expira em 30 dias. O de depuração expira em 1 dia.

## Versão

O `versionCode` é o número da execução do workflow, que cresce a cada acionamento. O Android recusa um APK com número menor que o instalado.

Não renomeie o `build-android.yml`. O GitHub recomeça a contagem no 1, e o APK novo não atualiza o app instalado.

## Quando falha

| Mensagem | O que fazer |
|---|---|
| `falta <nome> no ambiente apk` | Grave o segredo do passo 4 ou a variável do passo 5 |
| `LILICA_URL precisa ser https://servidor` | Tire o caminho do endereço e use `https://` |
| `o alias da chave aparece na LILICA_URL` | Crie a chave com outro alias, antes da primeira instalação |
| `o endereço da API não chegou do job conferir` | Procure `may contain secret` no log do `conferir`: um segredo aparece no endereço |
| `base64: invalid input` | Grave de novo o arquivo em base64, como no passo 4 |
| `keystore password was incorrect` | Grave de novo as duas senhas |
| `versionCode não foi trocado` | O Expo alterou o `build.gradle`. Ajuste o passo `Numerar a versão` |
| `assinado com o certificado de depuração` | O segredo guarda a chave errada. Grave a chave do passo 1 |
| `o APK recebido não é o que o job construir gerou` | Não instale nada dessa execução. Acione o workflow de novo e investigue |
| `o certificado do APK não é o da chave gravada nos segredos` | Compare a impressão do passo 1 com a do log, e grave a chave de novo |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | O app instalado tem outra chave. Compare as impressões antes de desinstalar |
