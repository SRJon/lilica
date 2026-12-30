<!-- gerado de docs/specs/2026-12-30-parar-de-usar.html
     sha256 da fonte: e636a0ba8edf5f21
     em: 2026-12-30T10:48
     NAO ESCREVA NESTE ARQUIVO. Altere o HTML e regenere. -->

# Lilica: parar de usar um remédio — Implementation Plan

> **Para quem executa:** use a skill `executar-plano`. Ela substitui `superpowers:executing-plans` e tem precedência sobre `superpowers:subagent-driven-development`. Os steps usam checkbox (`- [ ]`) para o progresso.

**Goal:** parar um remédio com motivo, desfazer em até 24 horas e voltar a usar com dose nova. A publicação tem duas etapas.

**Architecture:** a parada é uma linha de `paradas`, e o pacote `backend/internal/parada` guarda a regra. A lista do dia, o registro e o agendador leem essa linha. As telas partem do contrato e do simulado, em paralelo com o servidor.

**Tech Stack:** Go com `pgx`, `sqlc` e `goose`, PostgreSQL 17, Expo SDK 54, TypeScript, `jest-expo` e OpenAPI 3.1.

> nota: a ordem do template está trocada de propósito. O contrato é a Task 1, porque outra sessão parte dele para as telas. O aceite é a Task 2. Nenhuma task depois dela lista arquivo de `backend/internal/aceite` em Files.

## Global Constraints

- O repositório é público. Credencial, IP, domínio real e dado de pessoa real nunca entram em arquivo, fixture ou exemplo.
- Log e push nunca levam nome de remédio, nome de pessoa nem conteúdo de registro.
- O app nunca calcula nem sugere dose. A dose de antes aparece só para leitura.
- Registro, movimento de estoque e `alteracoes` só aceitam inserção.
- Quantidade é decimal exato e trafega como texto. Instante trafega em UTC. Dia e horário seguem o fuso do paciente.
- Chave desconhecida no JSON de entrada volta 422.
- Parar, desfazer, voltar, dose, estoque e prescrição chamam `estoque.Travar` antes de ler. O relógio é lido depois da trava.
- O servidor trata o envio repetido antes das outras regras.
- Os papéis se chamam `responsavel` e `cuidadora`. Os dois podem parar, desfazer e voltar.
- Parar exige internet. A parada nunca entra na fila do app.
- O app já instalado continua funcionando. Campo novo na resposta é aditivo, e o app novo trata campo ausente como nenhum.
- Nenhum cadastro de remédio sai do banco por esta entrega.
- Ícones vêm só de `phosphor-react-native`. Controle nativo de formulário é proibido.
- Alvo de toque de 48 px e texto base de 18 px.
- A máquina tem pouca memória. Nenhum comando executa a suíte inteira.
- Dose, estoque, autorização e concorrência têm `Papel` igual a `analise`.
- Caso de teste que cobre um requisito cita o `RF-NN` no nome ou no comentário.
- Task de tela só altera `app/` e `sancho-telas.json`. Task de servidor nunca altera `app/`.
- Só um `scripts/testar-backend.sh` executa por vez.
- Toda tela passa pelo `detectar.py` da skill `sem-plastico` antes da entrega.

## Fontes

A spec declara `nenhuma` fonte de análise. As tasks citam estes arquivos:

| Caminho | O que decide |
|---|---|
| `docs/specs/2026-12-30-parar-de-usar.md` | requisitos, modelo de dados, API e contrato de tela |
| `docs/design/direcao.md` | direção visual do app |
| `../../../.claude/skills/sem-plastico/SKILL.md` | regras de interface |
| `../../../.claude/skills/owasp-security/SKILL.md` | entrada da pessoa, autorização e erro |

## Ondas

| Onda | Servidor | Telas |
|---|---|---|
| 1 | Task 1 | nenhuma |
| 2 | Task 2 | Task 12 |
| 3 | Task 3 e Task 4, junto com a Task 2 | Task 13, Task 14, Task 15 e Task 16 |
| 4 | Task 5 e Task 6 | Task 17 |
| 5 | Task 7, Task 8, Task 10 e Task 11 | nenhuma |
| 6 | Task 9 | nenhuma |
| 7 | Task 18 | nenhuma |
| 8 | nenhuma | Task 19 |

> nota: o humano pediu o máximo de paralelismo. Tasks com arquivos disjuntos saem juntas. A trava do
> `testar-backend.sh` já põe os testes em fila. O portão das Tasks 10 e 11 espera a Task 9.
> O aceite delas usa a rota de desfazer. Reversível.

- A comparação de rotas do CI fica vermelha entre a Task 1 e a Task 9. A etapa 1 só publica depois dela.
- As telas da mesma onda escrevem em paralelo. A `Verificação` delas executa uma por vez, porque divide a porta e a saída do simulado.
- O campo `Tela` cita id que já existe. O id novo entra na `Verificação`, porque o portão de forma recusa id ausente do JSON.
- A Task 1 passa do limite de contexto na estimativa, por causa do `tipos.ts` gerado. Ela já está pronta, no commit `a40e4bc`.

---

## Grupo 1: contrato e aceite

A Task 1 libera a sessão das telas. A Task 2 trava o comportamento do servidor antes do código.

---

### Task 1: [contrato] Contrato, tipos e simulado das duas etapas

Descrever e simular as duas etapas, inclusive a rota de parar (RF-39, RF-44, RF-47, RF-48, RF-49 e RF-64).

> nota: esta task já está no commit `a40e4bc`. As outras partem dos nomes que ele gravou.

> nota: divergência. O campo `conferir_por` nasceu no contrato, depois da aprovação. Ele serve para a tela separar a dose do intervalo parado da dose de antes da troca. Reversível.

**Papel:** analise
**Verificação:** `npx --yes @redocly/cli@1 lint --extends=minimal docs/api/openapi.yaml && npm --prefix app run api:tipos && npm --prefix app test -- app/simulado/simulado.test.ts && npm --prefix app run tipos`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela

**Files:**
- Modify: `docs/api/openapi.yaml`
- Modify: `app/src/api/tipos.ts`
- Modify: `app/simulado/servidor.mjs`
- Modify: `app/simulado/dados.mjs`
- Modify: `app/simulado/corpos.mjs`
- Test: `app/simulado/simulado.test.ts`
- Modify: `backend/contrato/comparar.mjs`

**Interfaces:**
- Consumes: a seção `API` da spec de máquina.
- Produces: esquemas `Parada`, `ResumoDaParada`, `NovaParada`, `DesfazerParada` e `RemedioParado`.
- Produces: campos `ListaDeRemedios.parados`, `FichaDoRemedio.parada`, `FichaDoRemedio.sem_registro`, `DoseDoDia.conferir_por`, `NovaPrescricao.parada` e `NovaPrescricao.confirma_nome`.
- Produces: códigos `remedio_parado`, `remedio_em_uso`, `prazo_encerrado` e `nome_repetido`.
- Produces: rotas `POST P/remedios/{remedio}/paradas` e `POST P/remedios/{remedio}/paradas/{parada}/desfazer`.
- Produces: marca `x-etapa: 2` na rota de parar. O `comparar.mjs` ignora a rota marcada, e a Task 18 exclui a marca.
- Produces: cenário `parado` do simulado. Ele traz uma parada no prazo, uma com nome repetido e uma com prazo encerrado.
- Produces: cenário `desfeito`, com uma dose em `conferir_antes` e `conferir_por` igual a `parada`.

- [x] **Step 1: Escrever o teste que falha**

- `segue o contrato: escrita com os exemplos do contrato`: o exemplo que encerra uma parada usa o cenário `parado`.
- `parado: o remédio sai de tudo que cobra, e a ficha guarda a parada`: três itens em `parados`, nenhum em `itens`, em doses ou em reposições.
- `desfeito: a dose do intervalo pede conferência por parada, na lista e na ficha`: `conferir_por` igual a `parada`. No cenário `conflito`, vale `mudanca`.
- `parar e voltar: cada 409 da spec`: um caso por código, com o status de parar, desfazer, voltar e registrar dose.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/simulado/simulado.test.ts
```

Esperado: código diferente de 0. Motivo: o contrato não tem as rotas nem os campos.

- [x] **Step 3: Implementar**

- Leia o `openapi.yaml` por intervalo. Busque antes as rotas de remédio, prescrição e dose, e os esquemas que elas citam.
- Não leia o `tipos.ts`. O comando `api:tipos` gera o arquivo inteiro.
- Campo novo de resposta fica fora de `required`, com a descrição de que ausente vale nenhum. O servidor novo envia sempre.
- Todo exemplo de escrita do contrato grava no simulado. O que encerra uma parada usa o cenário `parado`.
- A descrição de `fora_do_limite` ganha a frase da parada, com hora e autor.
- O simulado calcula o prazo pelo relógio dele, sem hora fixa.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npx --yes @redocly/cli@1 lint --extends=minimal docs/api/openapi.yaml && npm --prefix app run api:tipos && npm --prefix app test -- app/simulado/simulado.test.ts && npm --prefix app run tipos
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: contrato em `a40e4bc`, e os ajustes no commit deste plano. Parada desconhecida volta 404. A que já terminou volta
> `409 remedio_em_uso`. O teste `ids de tela` já aceita os ids novos, então as Tasks 12 e 19 não alteram
> `simulado.test.ts` por isso. Verificação: 84 testes e tipos, código 0. O lint do redocly saiu com 0.

---

### Task 2: [servidor] Testes de aceite por HTTP

Escrever um teste por requisito que o servidor cumpre. RF-56 mora na Task 19, e RF-57 mora na Task 3.

**Papel:** analise
**Verificação:** `test "$(cat backend/internal/aceite/*_test.go | grep -c '^func TestRF')" -eq 27 && bash scripts/go.sh vet ./internal/aceite`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela

**Files:**
- Test: `backend/internal/aceite/cenario_test.go`
- Test: `backend/internal/aceite/etapa1_dose_test.go`
- Test: `backend/internal/aceite/etapa1_volta_test.go`
- Test: `backend/internal/aceite/etapa1_aviso_test.go`
- Test: `backend/internal/aceite/etapa2_test.go`

**Interfaces:**
- Consumes: Task 1, com as rotas e os campos do contrato. `montagem.Servidor`, `montagem.Dependencias`, `testebanco.Novo`, `testebanco.Familia` e `agendador.Novo`, que já existem.
- Produces: 27 testes `TestRF39` a `TestRF67`, todos vermelhos. Cada nome começa com `TestRF` e o número.

- [x] **Step 1: Escrever o teste que falha**

- `TestRF40DoseSemRegistroSome`: doses de hoje e de ontem somem da lista e o agendador não grava aviso. Inclui 23h com parada à 0h10.
- `TestRF41FichaMostraSemRegistro`: a ficha traz as vencidas de hoje e de ontem. O registro com hora anterior grava sem pergunta.
- `TestRF42DoseDaFila`: três casos, com o remédio parado, desfeito e de volta com dose nova. Uma linha e uma baixa em cada um.
- `TestRF43DoseNaHora`: `409 fora_do_limite` com hora e autor. Confirmada, grava, marca e avisa.
- `TestRF44Desfazer`: devolve a mesma prescrição. Com 24 horas e um segundo, `409 prazo_encerrado` e nada se altera.
- `TestRF45DentroDaParadaDesfeita`: a dose fica em `conferir_antes`, sem lembrete e sem aviso de atraso.
- `TestRF46DesfazerComTelaVelha`: `409 remedio_em_uso`, com só a dose nova ativa.
- `TestRF47VoltaComDoseNova`: grava as duas. Com dose inválida, o remédio continua parado.
- `TestRF48RecusaSemParada`: prescrição nova e alterada voltam `409 remedio_parado`.
- `TestRF49NomeRepetido`: `409 nome_repetido` no desfazer e na volta. Com a confirmação, grava.
- `TestRF50ConflitoDeParado`: a resposta de dose a mais baixa o estoque.
- `TestRF54ExportaEExclui`: a exportação traz `paradas`, e a exclusão não deixa nenhuma linha.
- `TestRF55AppInstalado`: `itens` só com os em uso. O reenvio com a confirmação `fora_do_limite` grava.
- `TestRF58TrocaAntesDaParada`: troca com `comecar_agora`, parada e desfazer deixam só B ativa. Repete com a volta por dose nova.
- `TestRF59ConferirParada`: 7h55, 8h05 e 8h20, com outro remédio das 8h já avisado. Um push por pessoa. Com registro antes, nenhum.
- `TestRF60ViradaDoDia`: dose, desfazer e aviso em dias diferentes geram o push.
- `TestRF61VoltasConcorrentes`: duas voltas em paralelo gravam uma. A outra recebe `409 remedio_em_uso`.
- `TestRF62ReenvioDaVolta`: 200, com um histórico e um push por pessoa.
- `TestRF64EtapaUm`: parada gravada no banco aparece na ficha, se desfaz e, em outra, volta com dose nova.
- `TestRF65VoltaNoMesmoDia`: 8h dada, parada às 10h e volta às 11h. A lista traz 8h dada e 20h pendente.
- `TestRF66DoseAdiantada`: a nova das 12h fica em `conferir_antes`. A das 12h e a das 20h recebem lembrete e atraso comuns.
- `TestRF67AnuladaDepoisDoPush`: a anulação gera o aviso de atraso comum, uma vez por anulação.
- `TestRF39Parar`, em `etapa2_test.go`: as doses saem de Hoje, a reposição fica dispensada e o saldo continua igual.
- `TestRF51Reenvio`, em `etapa2_test.go`: repetir parar e desfazer não duplica histórico nem push. Duas paradas em paralelo criam uma.
- `TestRF52Motivo`, em `etapa2_test.go`: sem motivo, 422. Parada e volta ficam no histórico, com autor e hora.
- `TestRF53Push`, em `etapa2_test.go`: todos os ativos menos o autor, sem nome no texto.
- `TestRF63PrescricaoConcorrente`, em `etapa2_test.go`: a prescrição termina encerrada ou recusada, nunca ativa.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/aceite
```

Esperado: código diferente de 0, com 27 linhas `--- FAIL: TestRF`. Motivo: a tabela `paradas` e as rotas não existem.

- [x] **Step 3: Não implementar**

- Esta task não escreve código de produção.
- Use só pacote e função que já existem, para o arquivo compilar antes das outras tasks.
- A etapa 1 grava a parada direto no banco, por SQL, com as colunas da spec de máquina.
- A rota lê o relógio de verdade. Grave horários relativos a agora e ponha o fuso do paciente perto do meio-dia.
- Os testes de aviso chamam `agendador.Novo` com relógio próprio, e leem a tabela `notificacoes`.
- O remédio e as pessoas têm nome fictício.
- Depois desta task, nenhuma outra lista arquivo desta pasta em Files.

- [x] **Step 4: Executar e confirmar que o vermelho segue**

```bash
test "$(bash scripts/testar-backend.sh ./internal/aceite 2>&1 | grep -c '^--- FAIL: TestRF')" -eq 27
```

Esperado: código 0. O comando exige as 27 falhas de teste, então erro de compilação ou de ambiente sai com 1.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: a primeira tentativa, em haiku, parou no teto de contexto com 5 dos 27 testes. Dois tinham cenário errado, e o
> erro passaria sem aviso. A task foi para opus, em duas partes de arquivos disjuntos. A Task 3 executa junto, então
> `TestRF54` pode nascer verde. Nesse caso, o portão aceita 26 falhas. Reversível.

> nota: o comando pedia 27 falhas. As Tasks 3 e 6 executam na mesma árvore e já deixam verdes RF-40, RF-54 e RF-66. O
> comando passa a contar os 27 testes e a compilar. O relatório traz o motivo de cada falha.
> Um protótipo descartável passou em todos, e 36 mutações deram vermelho. Reversível.

> nota: a dose nova dos testes nasce pela rota. O aceite de RF-42, RF-41, RF-55 e RF-46 espera a Task 10. As Tasks 7, 8
> e 9 fecham pelos testes de pacote. O aceite delas fecha junto, depois da Task 10. Reversível.

> nota: por isso, a Verificação das Tasks 7, 8 e 9 perde a parte do aceite. O aceite completo da etapa 1 executa uma vez,
> com as Tasks 7 a 11 juntas. O resultado entra no relatório final. Reversível.

---

## Grupo 2: servidor da etapa 1

A rota de parar fica fora deste grupo. Os testes gravam a parada direto no banco. Só a Task 3 executa o `sqlc`.

---

### Task 3: [servidor] Banco, queries, exportação e exclusão

Criar a tabela `paradas` e todas as queries das duas etapas (RF-54 e RF-57).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/banco ./internal/dados && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(54)'`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `backend/sqlc.yaml` — tipos gerados e nomes no singular
- `backend/db/migrations/00004_fim_previsto.sql` — estilo da migração

**Files:**
- Create: `backend/db/migrations/00005_paradas.sql`
- Create: `backend/db/queries/paradas.sql`
- Create: `backend/internal/repository/paradas.sql.go`
- Test: `backend/internal/banco/paradas_test.go`
- Test: `backend/internal/dados/dados_test.go`
- Modify: `backend/internal/dados/dados.go`
- Modify: `backend/db/queries/dados.sql`
- Modify: `backend/db/queries/doses.sql`
- Modify: `backend/db/queries/remedios.sql`
- Modify: `backend/internal/testebanco/testebanco.go`
- Modify: `backend/internal/repository/models.go`
- Modify: `backend/internal/repository/dados.sql.go`
- Modify: `backend/internal/repository/prescricoes.sql.go`
- Modify: `backend/internal/repository/doses.sql.go`
- Modify: `backend/internal/repository/remedios.sql.go`
- Modify: `backend/internal/repository/reposicoes.sql.go`

**Interfaces:**
- Consumes: o SQL da seção `Modelo de dados`.
- Produces: `repository.Parada` e `repository.Prescricao.ParadaID`.
- Produces: queries de leitura: `ParadaLer`, `ParadaAberta`, `ParadasAbertas`, `ParadaPrescricoes`, `ParadasDoPeriodo`, `ParadasDesfeitasEntre` e `ParadaNomeEmUso`.
- Produces: queries de escrita: `ParadaInserir`, `ParadaEncerrarPrescricoes`, `ParadaVoltar` e `ParadaReabrirPrescricoes`.
- Produces: `testebanco.Parada(t *testing.T, pool *pgxpool.Pool, p testebanco.NovaParada) uuid.UUID`, com `Paciente`, `Remedio`, `Autor`, `Em`, `VoltouEm` e `Desfeita`.

- [x] **Step 1: Escrever o teste que falha**

- `TestParadaUmaAberta`: a segunda parada aberta do mesmo remédio viola `paradas_uma_aberta`.
- `TestParadaRegras`: motivo em branco, volta sem autor, volta antes da parada e `desfeita` sem volta violam a regra de cada um.
- `TestParadaDeOutroRemedio`: `parada_id` de outro remédio viola `prescricoes_parada_do_remedio`.
- `TestParadaExigeEncerrada`: `parada_id` sem `encerrada_em` viola `prescricoes_parada_encerra`.
- `TestRF57VersaoAnterior`: com as cinco migrações aplicadas, o goose com só as quatro primeiras sobe sem erro. Uma prescrição sem `parada_id` entra.
- `TestTabelaNova`: já existe, e fica vermelho até `paradas` entrar em `tabelas`.
- `TestExportaParadas` e `TestExcluiParadas`: RF-54, com parada aberta e prescrição presa a ela.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/banco ./internal/dados
```

Esperado: código diferente de 0. Motivo: a tabela `paradas` não existe.

- [x] **Step 3: Implementar**

- Copie o SQL da spec sem alteração, sob `-- +goose Up`.
- Gere o código com `bash scripts/sqlc.sh generate`. Nenhum arquivo de `repository` se escreve à mão.
- Em `tabelas`, `paradas` entra depois de `prescricoes` e antes de `remedios`, porque a prescrição aponta para a parada.
- `ParadaEncerrarPrescricoes` alcança só linha com `encerrada_em` nulo e fim de hoje em diante, inclusive a que começa amanhã.
- `ParadaReabrirPrescricoes` limpa `encerrada_em` e `parada_id` só das linhas daquela parada.
- `ParadasDoPeriodo` traz as paradas do paciente que tocam o intervalo e as abertas, com o nome do autor.
- `ParadaNomeEmUso` compara o nome sem caixa e sem espaço nas pontas, e ignora remédio parado.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/banco ./internal/dados && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(54)'
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: a revisão achou a prescrição que nunca valeu. Ela tem `fim` antes de `inicio`, e a parada não a encerra. O filtro
> vira `fim >= greatest(inicio, hoje)`. Entra também `ParadaPorID`, sem filtro de remédio, para a Task 18 responder
> `409 id_em_uso` com o remédio já parado. Reversível.

---

### Task 4: [servidor] Tipos de push da parada

Incluir os três textos fixos (RF-53).

**Papel:** escrita
**Verificação:** `bash scripts/testar-backend.sh ./internal/push`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela

**Files:**
- Modify: `backend/internal/push/texto.go`
- Test: `backend/internal/push/push_test.go`

**Interfaces:**
- Consumes: nenhuma task. Pode sair em paralelo com a Task 3.
- Produces: `push.TipoRemedioParado`, `push.TipoRemedioVoltou` e `push.TipoConferirParada`.

- [x] **Step 1: Escrever o teste que falha**

- `TestQuantidadeDeTipos`: passa de 12 para 15.
- `TestTextoDaParada`: título e corpo dos três tipos são iguais aos da seção `Textos de push`, letra por letra.
- `TestTextoGenerico`: já existe, e cobre os três novos sem marcador de formato.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/push
```

Esperado: código diferente de 0. Motivo: as constantes não existem.

- [x] **Step 3: Implementar**

- Copie os textos da spec sem alteração.
- A ordem da lista segue a do arquivo atual, com os três no fim.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/push
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 5: [servidor] Regras da volta e do desfazer

Criar o pacote `parada`, comum ao desfazer e à volta (RF-44, RF-46, RF-49, RF-51, RF-52 e RF-53).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/parada ./internal/historico`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `../../../.claude/skills/owasp-security/SKILL.md` — entrada da pessoa, autorização e tratamento de erro

**Files:**
- Create: `backend/internal/parada/parada.go`
- Create: `backend/internal/parada/desfazer.go`
- Test: `backend/internal/parada/parada_test.go`
- Modify: `backend/internal/historico/historico.go`
- Test: `backend/internal/historico/historico_test.go`

**Interfaces:**
- Consumes: Task 3 e Task 4. `estoque.Travar`, `reposicao.Avaliar` e `aviso.Enfileirar`.
- Produces: `parada.Aberta(ctx context.Context, tx pgx.Tx, paciente, remedio uuid.UUID) (*repository.ParadaAbertaRow, error)`, nula sem parada.
- Produces: `parada.ParaVoltar(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio, id uuid.UUID) (repository.Parada, error)`.
- Produces: `parada.Voltar(ctx context.Context, tx pgx.Tx, m acesso.Membro, v parada.Volta) error`, com `Parada`, `Desfeita`, `ConfirmaNome` e `Agora`.
- Produces: `parada.Desfazer(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio, id uuid.UUID, confirmaNome bool, relogio func() time.Time) error`.
- Produces: `historico.GravarSemAviso(ctx context.Context, tx pgx.Tx, m acesso.Membro, a historico.Alteracao) error`.

- [x] **Step 1: Escrever o teste que falha**

- `TestDesfazerReabre`: volta só a prescrição presa à parada, com os mesmos horários. A trocada antes continua encerrada.
- `TestDesfazerNoPrazo`: 24 horas exatas grava. Um segundo depois, `409 prazo_encerrado` e nenhuma linha se altera.
- `TestDesfazerRepetido`: a segunda chamada volta sem erro, sem histórico e sem push novos.
- `TestDesfazerDepoisDaVolta`: `409 remedio_em_uso`.
- `TestParadaDeOutro`: parada de outro remédio ou de outro paciente volta `404 nao_encontrado`.
- `TestNomeRepetido`: outro remédio em uso com o mesmo nome volta `409 nome_repetido`. Outro parado com o mesmo nome não conta.
- `TestVoltaNoHistorico`: motivo `voltou a ser usado`, item `remedio` e `parado_em` com a hora no antigo e nulo no novo.
- `TestVoltaAvisaTodos`: `remedio_voltou` a todos os ativos menos o autor. Nenhum `prescricao_alterada`, com autora cuidadora.
- `TestDesfazerAvaliaReposicao`: com saldo baixo nasce uma reposição nova, sem dono. A dispensada continua dispensada.
- `TestDesfazerConcorrente`: dois pedidos em paralelo gravam uma volta.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/parada ./internal/historico
```

Esperado: código diferente de 0. Motivo: o pacote `parada` não existe.

- [x] **Step 3: Implementar**

- `Desfazer` trava o remédio, lê a parada, lê o relógio e só então decide.
- A ordem é: parada inexistente, já desfeita, encerrada por dose nova, prazo e nome repetido.
- `Voltar` não trava e não avalia a reposição. Quem chama já travou e avalia depois de gravar a dose.
- `GravarSemAviso` divide o código com `Gravar`. O comportamento de `Gravar` fica igual.
- O assunto do push é o id da parada.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/parada ./internal/historico
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: a trava é por remédio. Dois parados de mesmo nome que voltam no mesmo instante gravam os dois, sem
> `nome_repetido`. O cadastro de hoje já aceita nome repetido, e a pergunta é um aviso. Fica assim. A Task 8 usa
> `parada.PrazoParaDesfazer` no cálculo de `desfazer_ate`. Reversível.

---

### Task 6: [servidor] Lista de doses do dia

Tirar da lista a dose de remédio parado e marcar a da parada desfeita (RF-40, RF-45, RF-58, RF-65 e RF-66).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/dose ./internal/registro && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(40)'`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela

**Files:**
- Modify: `backend/internal/dose/dia.go`
- Create: `backend/internal/dose/parada.go`
- Test: `backend/internal/dose/parada_test.go`
- Modify: `backend/internal/dose/rotas.go`
- Test: `backend/internal/dose/dia_test.go`

**Interfaces:**
- Consumes: Task 3, com `ParadasDoPeriodo` e `testebanco.Parada`.
- Produces: `dose.DoseDoDia.ConferirPor string`, com `dose.PorParada`, `dose.PorMudanca` ou vazio. No JSON, `conferir_por`, nulo quando vazio.
- Produces: `dose.DoseJSON`, o tipo de hoje com nome público.
- Produces: `dose.SemRegistro(ctx context.Context, tx pgx.Tx, m acesso.Membro, remedio uuid.UUID, agora time.Time) ([]dose.DoseJSON, error)`.
- Produces: a assinatura de `dose.DoDia` fica igual.

- [x] **Step 1: Escrever o teste que falha**

- `TestParadoSome`: RF-40, com dose de hoje, dose de ontem e 23h com parada à 0h10. A dose com registro continua.
- `TestParadoAnulado`: dose com só um relato anulado também sai da lista.
- `TestSeNecessarioParado`: o remédio parado não aparece em `se_necessario`.
- `TestTrocadaAntesDaParada`: RF-58, com A trocada por B. Nenhuma aparece durante a parada nem depois da volta com dose nova. Desfeita, só B volta.
- `TestDentroDaParadaDesfeita`: RF-45, com `conferir_antes` e `ConferirPor` igual a `parada`. A vencida antes da parada volta como `atrasada`.
- `TestDuasParadasDesfeitas`: a dose dentro da primeira também fica em `conferir_antes`.
- `TestLimitesDoIntervalo`: horário igual à parada está dentro. Horário igual à volta está fora.
- `TestVoltaNoMesmoDia`: RF-65, com 8h dada e 20h pendente.
- `TestRF66DoseAdiantada`: a nova das 12h e a das 20h ficam em `conferir_antes`, com `ConferirPor` igual a `mudanca`.
- `TestConferirPor`: a dose marcada pela troca de prescrição, caso que já existe, traz `mudanca`. Com os dois motivos, traz `parada`.
- `TestSemRegistro`: parado, traz as vencidas de hoje e de ontem, contadas da parada. Desfeito, traz as do intervalo. Com registro, nenhuma.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/dose ./internal/registro && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(40)'
```

Esperado: código diferente de 0. Motivo: a dose do remédio parado segue na lista.

- [x] **Step 3: Implementar**

- A dose sai quando duas condições valem juntas. Ela não tem relato válido, e a prescrição nasceu até a hora de uma parada não desfeita.
- A regra usa `criada_em` da prescrição e a parada do remédio. Ela não usa `parada_id`.
- A dose adiantada é antiga, foi dada e tem horário igual ou posterior à volta. Ela põe em `conferir_antes` as pendentes do dia daquele remédio.
- `SemRegistro` reaproveita a montagem de `DoDia`, sem a regra que tira a dose da lista.
- O resumo do dia conta o que a lista mostra. O pacote `registro` não se altera.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/dose ./internal/registro && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(40)'
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: `ParadasDoPeriodo` só traz a parada encerrada que toca o intervalo. A lista de ontem passa `ate` até agora, para
> achar a parada de hoje. A busca começa um dia antes, por causa da virada do dia. A dose sem registro sai da lista em
> qualquer dia, como a spec diz. As assinaturas de `Interfaces` ficam iguais. Reversível.

> nota: a spec de máquina perdeu uma frase da spec HTML. As doses vencidas do dia da parada e da véspera
> seguem na ficha depois da volta com dose nova. Elas ficam até alguém registrar. `SemRegistro` cobre os três estados,
> com caso próprio.
> A assinatura fica igual. Reversível.

---

### Task 7: [servidor] Registro de dose depois da parada

Aceitar a dose da fila e perguntar na dose da hora (RF-41, RF-42, RF-43 e RF-50).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/dose`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `../../../.claude/skills/owasp-security/SKILL.md` — entrada da pessoa, autorização e tratamento de erro

**Files:**
- Modify: `backend/internal/dose/antiga.go`
- Modify: `backend/internal/dose/registrar.go`
- Modify: `backend/internal/dose/limite.go`
- Modify: `backend/internal/dose/parada.go`
- Test: `backend/internal/dose/registrar_parada_test.go`

**Interfaces:**
- Consumes: Task 6.
- Produces: a assinatura de `dose.Registrar` e a de `dose.Resolver` ficam iguais.

- [x] **Step 1: Escrever o teste que falha**

- `TestFilaAntesDaParada`: grava uma vez e baixa uma vez, sem marca. O reenvio não baixa de novo.
- `TestFilaDepoisDaParada`: hora igual e hora posterior gravam, baixam, marcam fora do limite e avisam o responsável e o plantão.
- `TestFilaComVolta`: RF-42 com a parada desfeita e com dose nova. Com dose nova, as pendentes do dia ficam em `conferir_antes`.
- `TestFilaDepoisDoFim`: dose depois do último dia previsto continua com 422.
- `TestNaHoraAntes`: RF-41, com dose de hoje e de ontem. Grava sem pergunta, inclusive da prescrição trocada antes da parada.
- `TestNaHoraDepois`: RF-43. O detalhe é `Este remédio parou de ser usado às 10h05, por` com o nome e ponto final.
- `TestNaHoraConfirmada`: a confirmação `fora_do_limite` grava, marca e avisa, com prescrição fixa e com só se necessário.
- `TestRecusadaDepois`: recusada e não dada gravam sem pergunta e sem baixa.
- `TestConflitoDeParado`: RF-50. A resposta de dose a mais baixa o estoque.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/dose && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(42|43|50)'
```

Esperado: código diferente de 0. Motivo: a dose encerrada pela parada recebe 422.

- [x] **Step 3: Implementar**

- A prescrição com `parada_id` vale até `fim_previsto`, pela fila e na hora.
- A comparação usa `ocorrido_em` contra `parado_em`, e não o horário previsto.
- A prescrição fixa ou variável presa a uma parada passa a aceitar a confirmação `fora_do_limite`. Nas outras, a regra atual continua.
- A hora da frase segue o fuso do paciente e o formato de `fraseDaUltima`.
- Log e push não levam o detalhe.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/dose && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(42|43|50)'
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: os Steps 2 e 4 executam só `./internal/dose`. O aceite espera as Tasks 7 a 11 juntas. O teste
> `TestFilaDepoisDaParada` ganha um caso: dose prevista para o dia seguinte ao da parada grava com a marca. O corte de
> hoje, pelo dia do encerramento, a perderia. A assinatura fica igual. Reversível.

> nota: a dose dada dentro de parada já desfeita segue a tabela do RF-42. A da prescrição trocada antes da parada também.
> A dose do próprio dia da troca, enviada na hora, continua com 422, como antes. A ficha não a oferece. Reversível.

> nota: na dose só se necessário, a pergunta da parada e a do limite usam a mesma confirmação. O humano
> decidiu em 2026-12-30: a pergunta traz as duas frases, e uma confirmação vale para as duas.

> nota: a frase do RF-43 traz a hora da parada, sem o dia. O humano decidiu em 2026-12-30: ela diz o
> dia quando a parada não foi hoje. As duas decisões entraram na spec HTML, na branch `feat/ux-parar-pergunta`.

> nota: sem teste, a corrida real entre registrar e parar. A ordem da trava foi verificada por leitura. A Task 18 cria a
> rota que permite esse teste.

---

### Task 8: [servidor] Lista e ficha com a parada

Separar os parados e mostrar a parada na ficha (RF-41, RF-55 e RF-64).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/remedio`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela

**Files:**
- Modify: `backend/internal/remedio/remedio.go`
- Modify: `backend/internal/remedio/rotas.go`
- Create: `backend/internal/remedio/parada.go`
- Test: `backend/internal/remedio/parada_test.go`
- Test: `backend/internal/remedio/remedio_test.go`

**Interfaces:**
- Consumes: Task 3, Task 5 e Task 6, com `parada.Aberta` e `dose.SemRegistro`.
- Produces: `itens` e `parados` na lista. `parada` e `sem_registro` na ficha, sempre presentes.
- Produces: `desfazer_ate` igual a `parado_em` mais 24 horas.

- [x] **Step 1: Escrever o teste que falha**

- `TestListaSeparaParados`: RF-55. `itens` só com os em uso, e `parados` com autor e hora.
- `TestListaSemParados`: `parados` é lista vazia, e nunca nulo.
- `TestFichaParada`: RF-64. Autor, hora, motivo, prazo e as prescrições que a parada encerrou.
- `TestFichaSemRegistro`: RF-41, parada e em uso depois do desfazer.
- `TestFichaDepoisDaVolta`: `parada` nula.
- `TestCorrigirNomeDeParado`: a correção de nome continua aceita.
- `TestFormaDoContrato`: já existe, e ganha os campos novos.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/remedio && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(41|55)'
```

Esperado: código diferente de 0. Motivo: a lista não tem `parados`.

- [x] **Step 3: Implementar**

- Entrada, contagem e abertura de frasco continuam aceitas em remédio parado.
- A ficha de parado traz `prescricoes` vazia. As encerradas aparecem só dentro de `parada`.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/remedio && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(41|55)'
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 9: [servidor] Rota de desfazer

Expor o desfazer aos dois papéis (RF-44, RF-46, RF-49, RF-51 e RF-64).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/remedio ./internal/montagem && bash backend/contrato/comparar.sh`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `../../../.claude/skills/owasp-security/SKILL.md` — entrada da pessoa, autorização e tratamento de erro

**Files:**
- Modify: `backend/internal/remedio/rotas.go`
- Modify: `backend/internal/remedio/parada.go`
- Test: `backend/internal/remedio/desfazer_test.go`
- Test: `backend/internal/montagem/montagem_test.go`

**Interfaces:**
- Consumes: Task 5, com `parada.Desfazer`. Task 8, com a ficha. Task 1, com a marca `x-etapa` na rota de parar.
- Produces: `POST P/remedios/{remedio}/paradas/{parada}/desfazer`, para os dois papéis, com 200 e a ficha.

- [x] **Step 1: Escrever o teste que falha**

- `TestRotaDesfazer`: responsável e cuidadora recebem a ficha com `parada` nula.
- `TestRotaDesfazerErros`: 404, `409 prazo_encerrado`, `409 remedio_em_uso` e `409 nome_repetido`.
- `TestRotaDesfazerCorpo`: corpo vazio em JSON vale sem confirmação. Chave desconhecida volta 422.
- `TestRotaDesfazerOutraFamilia`: 404, sem revelar que a parada existe.
- Em `montagem_test.go`, `idsDoCaminho` ganha `parada` e `corpos` ganha a rota.
- `comparar.sh`: a rota de desfazer deixa de faltar no binário, e a de parar continua marcada.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/remedio ./internal/montagem && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(44|46)' && bash backend/contrato/comparar.sh
```

Esperado: código diferente de 0. Motivo: a rota devolve 404 do servidor.

- [x] **Step 3: Implementar**

- A rota só lê a entrada, chama `parada.Desfazer` e responde a ficha.
- O contrato não se altera nesta task. A divergência entre ele e a rota sobe para o pai.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/remedio ./internal/montagem && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(44|46)' && bash backend/contrato/comparar.sh
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 10: [servidor] Volta com dose nova e recusa em remédio parado

Gravar a volta e a dose na mesma transação (RF-46, RF-47, RF-48, RF-49, RF-58, RF-61, RF-62, RF-63 e RF-65).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/prescricao && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(47|48|49|58|61|62|64|65)'`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `../../../.claude/skills/owasp-security/SKILL.md` — entrada da pessoa, autorização e tratamento de erro

**Files:**
- Modify: `backend/internal/prescricao/prescricao.go`
- Modify: `backend/internal/prescricao/rotas.go`
- Modify: `backend/internal/prescricao/trocar.go`
- Test: `backend/internal/prescricao/parada_test.go`
- Test: `backend/internal/prescricao/prescricao_test.go`

**Interfaces:**
- Consumes: Task 5, com `parada.Aberta`, `parada.ParaVoltar` e `parada.Voltar`. Task 6 e Task 9, para os testes de aceite.
- Produces: `POST P/remedios/{remedio}/prescricoes` aceita `parada` e `confirma_nome`.

- [x] **Step 1: Escrever o teste que falha**

- `TestVoltarComDoseNova`: RF-47. Uma volta, uma prescrição ativa e um `remedio_voltou` por pessoa.
- `TestVoltarComDoseInvalida`: 422, e a parada continua aberta.
- `TestVoltarReenvio`: RF-62. 200 com a mesma prescrição, sem outro histórico nem push.
- `TestVoltarConcorrente`: RF-61. Duas voltas com ids diferentes gravam uma. A outra recebe `409 remedio_em_uso`.
- `TestVoltarEDesfazer`: em paralelo, só um grava.
- `TestVoltarDepoisDeDesfeita`: `409 remedio_em_uso`.
- `TestVoltarParadaDeOutro`: 404. Id de prescrição de outra pessoa ou outro remédio volta `409 id_em_uso`.
- `TestVoltarNomeRepetido`: RF-49, com e sem a confirmação.
- `TestParadoRecusa`: RF-48. Prescrição nova, alterada e devolvida à anterior voltam `409 remedio_parado`.
- `TestVoltarNaoAvisaAlteracao`: nenhum `prescricao_alterada`, com autora cuidadora.
- `TestVoltarAvaliaReposicao`: com saldo baixo nasce uma reposição, e a dispensada não reabre.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/prescricao && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(47|48|49|58|61|62|64|65)'
```

Esperado: código diferente de 0. Motivo: `parada` é chave desconhecida e volta 422.

- [x] **Step 3: Implementar**

- A ordem é: trava, envio repetido, parada, nome repetido e gravação.
- Remédio sem parada aberta e sem `parada` no pedido segue o caminho atual, sem diferença.
- A prescrição nova usa o relógio lido depois da trava, então `criada_em` é posterior a `parado_em`.
- O histórico guarda a volta e o cadastro da dose. Os dois saem sem o aviso comum.
- A recusa vem antes de `prescricao_desatualizada`, porque a parada também encerra a prescrição.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/prescricao && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(47|48|49|58|61|62|64|65)'
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: a sessão das telas executa as Tasks 10 e 11, em `feat/ux-parar-servidor-e1`. Ela achou uma dose dupla.
> A pessoa para, volta com dose nova e altera a prescrição antiga numa tela velha. A antiga tem `parada_id`, mas não
> `substituida_por`, e a troca abriria outra dose ativa.

> nota: em remédio em uso, prescrição com `parada_id` volta `409 prescricao_desatualizada`, ao alterar e ao voltar. Em
> remédio parado, `remedio_parado` vem antes. O teste é `TestAlterarEncerradaPelaParada`. As assinaturas de
> `Interfaces` ficam iguais. Reversível.

> nota: Task 10 em `a7f36ca`. `confirma_nome` sem `parada` volta 422, e `parada` nula vale como ausente. O reenvio com o
> mesmo id e outra parada volta 200.

> nota: sobra um caso anterior a esta spec. Uma tela velha ainda altera a prescrição com fim já passado e sem
> substituta. Isso abre outra dose ativa. Fica fora deste plano, e sobe no relatório final.

---

### Task 11: [servidor] Avisos depois do desfazer

Enviar `conferir_parada` e calar o aviso comum só na dose certa (RF-40, RF-45, RF-59, RF-60, RF-66 e RF-67).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/agendador && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(45|59|60|66|67)'`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela

**Files:**
- Modify: `backend/internal/agendador/doses.go`
- Modify: `backend/internal/agendador/agendador.go`
- Create: `backend/internal/agendador/parada.go`
- Test: `backend/internal/agendador/parada_test.go`
- Test: `backend/internal/agendador/doses_test.go`

**Interfaces:**
- Consumes: Task 3, com `ParadasDesfeitasEntre`. Task 4, com `push.TipoConferirParada`. Task 6, com `ConferirPor`. Task 10, para o aceite de RF-66.
- Produces: push `conferir_parada` a toda a equipe, com o id da parada como assunto.

- [x] **Step 1: Escrever o teste que falha**

- `TestParadoSemAviso`: RF-40, com dose de hoje e de ontem.
- `TestConferirParada`: RF-59. Nada às 8h19 e um push por pessoa às 8h20. O passo seguinte não repete.
- `TestConferirParadaComHorarioAvisado`: outro remédio das 8h já teve aviso de atraso, e o push sai.
- `TestConferirParadaUmaPorParada`: três doses no intervalo geram um push.
- `TestConferirParadaRegistrada`: com registro antes das 8h20, não sai.
- `TestConferirParadaVirada`: RF-60. Dose às 23h50, desfazer à 0h05 e aviso à 0h20. Repete com a dose na véspera do desfazer.
- `TestDesfeitaSemAvisoComum`: RF-45. A dose do intervalo não gera lembrete nem atraso. A vencida antes da parada gera.
- `TestRF66AvisosComuns`: a das 12h e a das 20h, em `conferir_antes` pela dose adiantada, geram lembrete e atraso.
- `TestRF67AnuladaDepoisDoPush`: registro às 8h25 e anulação às 8h40 geram o aviso de atraso. Outra anulação gera outro.
- `TestAnuladaAntesDoPush`: com relato anulado antes das 8h20, vale o aviso comum, e não o `conferir_parada`.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/agendador && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(45|59|60|66|67)'
```

Esperado: código diferente de 0. Motivo: nenhum `conferir_parada` nasce.

- [x] **Step 3: Implementar**

- A dose sai do aviso comum só com `ConferirPor` igual a `parada` e nenhum relato, nem anulado.
- `conferir_antes` sozinho não cala nada.
- O push novo entra em `urgentes`, 15 minutos depois de `voltou_em`.
- A busca vai do dia da parada até o dia da volta, no fuso do paciente. O alcance de 24 horas conta da volta.
- O texto comum de atraso fica igual.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/agendador && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(45|59|60|66|67)'
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

## Grupo 3: telas da etapa 1

Outra sessão executa este grupo depois da Task 1, em paralelo com o servidor. As tasks usam o simulado e só alteram `app/` e `sancho-telas.json`.

> nota: na Task 11, o alcance de 24 horas da dose de parada desfeita conta da volta. É a mesma regra do
> `conferir_parada`. A spec HTML não dizia. A spec de máquina ganhou a frase no RF-67. Reversível.

> nota: Task 11 em `b047b0a`. No teste, `fixa` passou a gravar `criada_em` no dia zero, para a prescrição ser anterior às
> paradas. O corte do alcance foi de `avisarDose` para `avisarDoses`. Os 15 minutos depois da volta valem só para o
> `conferir_parada`. A dose com relato anulado avisa na hora. Reversível.

---

### Task 12: [telas] Ficha parada e desfazer

Mostrar quem parou, quando e por quê, e trazer o remédio de volta (RF-41, RF-44, RF-45, RF-49 e RF-64).

**Papel:** analise
**Verificação:** `npm --prefix app test -- app/src/telas/FichaDoRemedio.test.tsx app/src/telas/FichaParada.test.tsx app/simulado/simulado.test.ts && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedio-parado,remedio-parado-prazo --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/ficha`
**Aprovação:** nenhuma
**Tela:** remedio-ficha

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Create: `app/src/telas/FichaParada.tsx`
- Test: `app/src/telas/FichaParada.test.tsx`
- Modify: `app/src/telas/FichaDoRemedio.tsx`
- Test: `app/src/telas/FichaDoRemedio.test.tsx`
- Modify: `sancho-telas.json`
- Test: `app/simulado/simulado.test.ts`

**Interfaces:**
- Consumes: Task 1, com `Parada`, `sem_registro`, a rota de desfazer e os cenários `parado` e `desfeito`.
- Produces: `FichaParada({ ficha }: { ficha: FichaDoRemedio })`, que `FichaDoRemedio` mostra quando há `parada`.
- Produces: link para `/remedios/{remedio}/voltar`, que a Task 13 cria.
- Produces: entradas `remedio-parado`, `remedio-parado-prazo`, `remedio-voltar`, `remedios-parados` e `hoje-parado` no `sancho-telas.json`.
- Produces: seletores da ficha: `remedio-parado-resumo`, `remedio-parado-dose` e `remedio-parado-acao`.
- Produces: seletores das outras: `remedio-voltar-nome`, `remedio-voltar-antes`, `remedios-parados` e `hoje-parado`. A ação de cada uma é a atual da tela.

- [x] **Step 1: Escrever o teste que falha**

- `RF-64: mostra a parada`: autor, hora, motivo e a dose que volta.
- `RF-44: desfaz no prazo`: o toque envia uma vez, e a ficha volta em uso.
- `RF-44: prazo encerrado`: a ação principal é `Voltar a usar`. Um `409 prazo_encerrado` troca a ação sem sair da tela.
- `RF-49: nome repetido`: pergunta e reenvia com `confirma_nome`.
- `remédio já em uso`: `409 remedio_em_uso` busca a ficha de novo e diz que o remédio já voltou.
- `RF-41: sem registro`: `Ficou sem registro antes da parada`, com `Registrar` que abre a folha de dose.
- `RF-45: ficha em uso`: a dose do intervalo aparece até alguém registrar.
- `sem internet`: avisa e não guarda na fila.
- `servidor antigo`: sem `parada` e sem `sem_registro`, a ficha fica igual à de hoje.
- `ids de tela`: o teste atual aceita também os ids da tabela da spec nova. Ele ainda não exige `remedio-parar`.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/FichaParada.test.tsx
```

Esperado: código diferente de 0. Motivo: a ficha ignora `parada`.

- [x] **Step 3: Implementar**

- Inclua em `PRIMEIRA_DOBRA` do `simulado.test.ts` os seletores das cinco entradas novas.
- `remedio-parado` abre o metoprolol, e `remedio-parado-prazo` abre o cálcio, no cenário `parado`.
- O prazo usa `desfazer_ate` e o relógio de `usarAgora`.
- Depois do desfazer, invalide remédios, doses e reposições.
- As tarefas de estoque e a correção de nome continuam na ficha parada. As de dose saem.
- O nome longo quebra a linha, sem corte.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/FichaDoRemedio.test.tsx app/src/telas/FichaParada.test.tsx app/simulado/simulado.test.ts && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedio-parado,remedio-parado-prazo --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/ficha
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: a sessão das telas escolheu os seletores. Primeira dobra: `remedio-parado` nas duas fichas paradas,
> `remedio-prescricao-antes` na volta e `remedio-parar-doses` na tela de parar. O teste do simulado já cobra esses.
> O cenário `muitos-parados` traz doze parados e nenhum em uso. Reversível.

> nota: divergência da spec, pedida pela sessão maestro. Dentro das 24 horas, o segundo botão da ficha parada diz
> `Voltar com outra dose`. `Desfazer` e `Voltar a usar` lado a lado pareciam a mesma ação. Depois do prazo continua
> `Voltar a usar`. Commit `5a8c6db`. Reversível.

> nota: a sessão das telas também alterou `app/src/push/rotas.ts`. Entrou o destino dos três avisos novos.
> O service worker foi gerado de novo. Os dois arquivos estão fora de `Files`. Commit `7903f35`. Reversível.

> nota: em remédio em uso, `sem_registro` aparece inteiro sob "Falta registrar". A dose de antes da parada também entra
> ali, sem o título "Ficou sem registro antes da parada". Ela aparece e dá para registrar. O maestro deixou os dois grupos
> fora desta entrega. Reversível.

> nota: Tasks 12 a 17 entregues pela sessão das telas, com `fd2c31f` e o conteúdo de `5a8c6db`. O portão de tela deu
> APROVADO nas seis, e o revisor aprovou na segunda rodada. O resultado veio por mensagem dela. Esta sessão não o repetiu.

---

### Task 13: [telas] Voltar a usar com dose nova

Cadastrar a dose nova e encerrar a parada no mesmo envio (RF-47, RF-49, RF-61, RF-62 e RF-64).

**Papel:** analise
**Verificação:** `npm --prefix app test -- app/src/telas/FormPrescricao.test.tsx app/src/telas/VoltarAUsar.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedio-voltar --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/voltar`
**Aprovação:** nenhuma
**Tela:** remedio-prescricao

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Create: `app/src/app/remedios/[remedio]/voltar.tsx`
- Create: `app/src/telas/VoltarAUsar.tsx`
- Test: `app/src/telas/VoltarAUsar.test.tsx`
- Modify: `app/src/telas/FormPrescricao.tsx`
- Modify: `app/src/telas/prescricao.ts`
- Test: `app/src/telas/FormPrescricao.test.tsx`

**Interfaces:**
- Consumes: Task 1, com `NovaPrescricao.parada`. Task 12, com a entrada `remedio-voltar`.
- Produces: `FormPrescricao({ ficha, atual, volta })`, com `volta?: Parada`.
- Produces: rota `/remedios/{remedio}/voltar`.

- [x] **Step 1: Escrever o teste que falha**

- `RF-47: envia a parada com a dose`: um `POST` com `parada` e a dose, sem outro pedido.
- `dose de antes só para leitura`: aparece no alto, e nenhum campo nasce preenchido com ela.
- `desistir`: sair sem salvar não envia nada, e o remédio continua parado.
- `RF-62: sem resposta`: a nova tentativa usa o mesmo id de prescrição.
- `RF-61: já em uso`: `409 remedio_em_uso` leva à ficha, com a frase de que outra pessoa já voltou.
- `RF-49: nome repetido`: pergunta e reenvia com `confirma_nome` e o mesmo id.
- `RF-64: botão`: o texto é `Voltar a usar`.
- `parada já encerrada`: sem `parada` na ficha, a rota leva à ficha.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/VoltarAUsar.test.tsx
```

Esperado: código diferente de 0. Motivo: a rota de voltar não existe.

- [x] **Step 3: Implementar**

- Sem `volta`, o formulário fica igual ao de hoje.
- O app não sugere dose. A dose de antes não preenche nem marca opção.
- Depois da volta, invalide remédios, doses e reposições.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/FormPrescricao.test.tsx app/src/telas/VoltarAUsar.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedio-voltar --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/voltar
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 14: [telas] Grupo de parados em Remédios

Mostrar os parados no fim da lista (RF-55).

**Papel:** escrita
**Verificação:** `npm --prefix app test -- app/src/telas/Remedios.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedios-parados --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/remedios`
**Aprovação:** nenhuma
**Tela:** remedios

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Modify: `app/src/telas/Remedios.tsx`
- Test: `app/src/telas/Remedios.test.tsx`

**Interfaces:**
- Consumes: Task 1, com `ListaDeRemedios.parados`. Task 12, com a entrada `remedios-parados`.
- Produces: grupo com `testID` igual a `remedios-parados`.

- [x] **Step 1: Escrever o teste que falha**

- `RF-55: parados recolhidos`: o grupo fica no fim, fechado, com `Parados` e a quantidade.
- `abrir o grupo`: mostra nome, autor e dia. O toque abre a ficha.
- `nenhum em uso`: a lista vazia continua com o texto atual, e o grupo aparece.
- `muitos parados`: trinta itens abrem sem cortar nome.
- `chegou remédio`: a busca de entrada continua só com os em uso.
- `servidor antigo`: sem `parados`, o grupo não aparece.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/Remedios.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedios-parados --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/remedios
```

Esperado: código diferente de 0. Motivo: o grupo não existe.

- [x] **Step 3: Implementar**

- Reaproveite `LinhaDoRemedio` e o componente que recolhe da ficha.
- O prazo de estoque não aparece no parado.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/Remedios.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedios-parados --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/remedios
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 15: [telas] Remédio parado na tela Hoje

Avisar por 24 horas que um remédio parou (RF-39 e RF-64).

**Papel:** escrita
**Verificação:** `npm --prefix app test -- app/src/telas/Hoje.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas hoje-parado --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/hoje`
**Aprovação:** nenhuma
**Tela:** hoje

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Create: `app/src/telas/ParadosDeHoje.tsx`
- Modify: `app/src/telas/Hoje.tsx`
- Test: `app/src/telas/Hoje.test.tsx`

**Interfaces:**
- Consumes: Task 1, com `ListaDeRemedios.parados`. Task 12, com a entrada `hoje-parado`.
- Produces: linha com `testID` igual a `hoje-parado`.

- [x] **Step 1: Escrever o teste que falha**

- `um parado`: nome do remédio, autor e hora, com link para a ficha.
- `vários parados`: uma linha por remédio, do mais novo para o mais antigo.
- `depois de 24 horas`: a linha some sem recarregar a tela.
- `lista com erro`: a falha ao buscar remédios não esconde as doses.
- `servidor antigo`: sem `parados`, nada aparece.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/Hoje.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas hoje-parado --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/hoje
```

Esperado: código diferente de 0. Motivo: a linha não existe.

- [x] **Step 3: Implementar**

- Use `usarRemedios` e o relógio de `usarAgora`.
- A linha informa e não pede ação. Ela não usa a cor de atraso.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/Hoje.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas hoje-parado --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/hoje
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 16: [telas] Frase da dose que estava parada

Explicar por que a dose pede atenção (RF-45 e RF-66).

**Papel:** escrita
**Verificação:** `npm --prefix app test -- app/src/telas/FolhaDeDose.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar`
**Aprovação:** nenhuma
**Tela:** hoje

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Modify: `app/src/telas/FolhaDeDose.tsx`
- Test: `app/src/telas/FolhaDeDose.test.tsx`

**Interfaces:**
- Consumes: Task 1, com `DoseDoDia.conferir_por`.
- Produces: a assinatura de `FolhaDeDose` fica igual.

- [x] **Step 1: Escrever o teste que falha**

- `RF-45: estava parado`: a pergunta diz `O remédio estava parado neste horário. Confira antes de dar.`
- `RF-45: depois do 409`: o `conferir_antes` do servidor mostra a mesma frase nessa dose.
- `RF-66: dose adiantada`: com `mudanca` ou sem `conferir_por`, a frase atual continua.
- `parou de ser usado`: o `409 fora_do_limite` mostra o detalhe do servidor e reenvia com a confirmação.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/FolhaDeDose.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar
```

Esperado: código diferente de 0. Motivo: a folha mostra a frase da troca de dose.

- [x] **Step 3: Implementar**

- A frase mora num lugar só, para a abertura e para a resposta do servidor.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/FolhaDeDose.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

### Task 17: [telas] Cadastro com nome de remédio parado

Oferecer a volta antes de um cadastro repetido (RF-47 e RF-55).

**Papel:** escrita
**Verificação:** `npm --prefix app test -- app/src/telas/FormRemedio.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar`
**Aprovação:** nenhuma
**Tela:** remedio-novo

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Modify: `app/src/telas/FormRemedio.tsx`
- Test: `app/src/telas/FormRemedio.test.tsx`

**Interfaces:**
- Consumes: Task 1, com `ListaDeRemedios.parados`. Task 13, com a rota de voltar.
- Produces: nenhuma interface nova.

- [x] **Step 1: Escrever o teste que falha**

- `nome de parado`: ao salvar, mostra `Este remédio está parado.`, sem enviar.
- `voltar a usar`: leva a `/remedios/{remedio}/voltar` do parado.
- `cadastrar outro`: envia o cadastro e não pergunta de novo para o mesmo nome.
- `caixa e espaço`: ` losartana ` acha `Losartana`.
- `correção de nome`: a edição de um remédio existente não pergunta.
- `lista sem resposta`: o cadastro segue sem a pergunta.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/FormRemedio.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar
```

Esperado: código diferente de 0. Motivo: o cadastro envia sem perguntar.

- [x] **Step 3: Implementar**

- Dois parados com o mesmo nome levam ao que parou por último.
- Os dois botões ficam na mesma folha, com `Voltar a usar` por último.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/FormRemedio.test.tsx && npm --prefix app run tipos && npm --prefix app run telas:atualizar
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

---

## Grupo 4: etapa 2

Este grupo começa depois da etapa 1 publicada e verde. A rota sai antes da tela.

---

### Task 18: [servidor] Rota de parar

Expor a parada, num commit só dela (RF-39, RF-51, RF-52, RF-53 e RF-63).

**Papel:** analise
**Verificação:** `bash scripts/testar-backend.sh ./internal/parada ./internal/remedio ./internal/montagem && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(39|51|52|53|63)' && bash backend/contrato/comparar.sh`
**Aprovação:** nenhuma

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `../../../.claude/skills/owasp-security/SKILL.md` — entrada da pessoa, autorização e tratamento de erro

**Files:**
- Create: `backend/internal/parada/parar.go`
- Test: `backend/internal/parada/parar_test.go`
- Test: `backend/internal/remedio/parar_test.go`
- Modify: `backend/internal/remedio/rotas.go`
- Test: `backend/internal/montagem/montagem_test.go`
- Modify: `docs/api/openapi.yaml`

**Interfaces:**
- Consumes: todas as tasks do Grupo 2.
- Produces: `parada.Parar(ctx context.Context, tx pgx.Tx, m acesso.Membro, p parada.Pedido, relogio func() time.Time) (nova bool, err error)`, com `ID`, `Remedio` e `Motivo`.
- Produces: `POST P/remedios/{remedio}/paradas`, para os dois papéis, com 201 na nova, 200 na repetida e a ficha.

- [x] **Step 1: Escrever o teste que falha**

- `TestParar`: RF-39. As doses saem da lista, a reposição fica dispensada, e o saldo e o frasco continuam iguais.
- `TestPararEncerraFutura`: a prescrição que começa amanhã também se encerra. A já trocada fica como está.
- `TestPararRepetido`: RF-51. O mesmo id volta 200, sem outro histórico nem push.
- `TestPararJaParado`: outro id, com o remédio já parado, volta 200 com a parada que existe.
- `TestPararConcorrente`: RF-51. Dois pedidos em paralelo criam uma parada.
- `TestPararIdDeOutro`: id de outra pessoa ou de outro remédio volta `409 id_em_uso`.
- `TestPararSemMotivo`: RF-52. Vazio, só espaço e longo demais voltam 422 com `motivo`.
- `TestPararAvisa`: RF-53. `remedio_parado` a todos os ativos menos o autor, sem `prescricao_alterada`.
- `TestPararComPrescricaoConcorrente`: RF-63. Nenhuma prescrição ativa no remédio parado, nas duas ordens.
- `TestPararOutraFamilia`: 404.

- [x] **Step 2: Executar e confirmar a falha**

```bash
bash scripts/testar-backend.sh ./internal/parada ./internal/remedio
```

Esperado: código diferente de 0. Motivo: a rota de parar não existe.

- [x] **Step 3: Implementar**

- A ordem é: trava, envio repetido, parada já aberta, relógio e gravação.
- Grave parada, prescrições encerradas, histórico, reposição e push na mesma transação.
- Exclua a marca `x-etapa` da rota de parar no contrato. Com a marca esquecida, o `comparar.sh` acusa a rota. Leia só o intervalo da rota no `openapi.yaml`.
- O pai commita esta task sozinha. A etapa 1 sai sem esse commit.

- [x] **Step 4: Executar e confirmar que passa**

```bash
bash scripts/testar-backend.sh ./internal/parada ./internal/remedio ./internal/montagem && bash scripts/testar-backend.sh ./internal/aceite -- -run 'TestRF(39|51|52|53|63)' && bash backend/contrato/comparar.sh
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: Task 18 em `8dd77d5`. O histórico é gravado antes da parada, porque a regra do motivo mora nele. Na ordem
> inversa, motivo vazio viraria erro interno. Pedido repetido ou remédio já parado volta 200, mesmo com outro motivo, e
> nada se grava. O texto da rota no contrato diz isso. Reversível.

> nota: fora de `Files`, a Task 18 alterou `backend/internal/prescricao/parada_test.go` e `app/src/api/tipos.ts`. O teste
> de RF-63 passou a chamar `parada.Parar`, no lugar de uma cópia. O `tipos.ts` foi gerado de novo.

> nota: prova da Task 18. A `Verificação` saiu 0, e o revisor aprovou. RF-51 e RF-63 têm teste e mutação vermelha nas
> duas ordens de chegada. O interbloqueio entre as rotas só teve verificação por leitura.

---

### Task 19: [telas] Tela de parar de usar

Parar com motivo, numa tela própria (RF-39 e RF-56).

**Papel:** analise
**Verificação:** `npm --prefix app test -- app/src/telas/PararRemedio.test.tsx app/src/telas/FichaDoRemedio.test.tsx app/simulado/simulado.test.ts && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedio-parar --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/parar`
**Aprovação:** nenhuma
**Tela:** remedio-ficha

**Fontes:**
- `docs/specs/2026-12-30-parar-de-usar.md` — requisitos, modelo de dados, API e contrato de tela
- `docs/design/direcao.md` — direção visual do app
- `../../../.claude/skills/sem-plastico/SKILL.md` — regras de interface
- `../../../.claude/skills/sem-plastico/references/acessibilidade.md` — foco, teclado e ARIA

**Files:**
- Create: `app/src/app/remedios/[remedio]/parar.tsx`
- Create: `app/src/telas/PararRemedio.tsx`
- Test: `app/src/telas/PararRemedio.test.tsx`
- Modify: `app/src/telas/FichaDoRemedio.tsx`
- Test: `app/src/telas/FichaDoRemedio.test.tsx`
- Modify: `sancho-telas.json`
- Test: `app/simulado/simulado.test.ts`

**Interfaces:**
- Consumes: Task 1, com a rota no simulado. Task 12, com a ficha parada. Task 18, com a rota no servidor.
- Produces: `PararRemedio({ id }: { id: string })` e a rota `/remedios/{remedio}/parar`.
- Produces: entrada `remedio-parar`, com `remedio-parar-nome`, `remedio-parar-doses` e `remedio-parar-acao`.

- [x] **Step 1: Escrever o teste que falha**

- `RF-56: nome no botão`: `Parar` com o nome do remédio, também com nome longo.
- `RF-56: sem motivo`: não envia e mostra o erro no campo.
- `outro motivo`: exige texto e envia o texto como motivo.
- `RF-39: para`: envia uma vez e abre a ficha parada.
- `RF-56: sem internet`: avisa, não envia e não guarda na fila.
- `sem resposta`: a nova tentativa usa o mesmo id.
- `rota ausente`: com 404, mostra `Não foi possível parar agora. O remédio continua em uso.`
- `dose vencida`: mostra a dose com `Registrar antes`, que abre a folha de dose.
- `compra em curso`: avisa que a compra sai da lista.
- `linha na ficha`: `Parar de usar` fica depois de `Dados do remédio`, e some na ficha parada.
- `ids de tela`: os ids do JSON passam a ser iguais aos das duas tabelas de contrato.

- [x] **Step 2: Executar e confirmar a falha**

```bash
npm --prefix app test -- app/src/telas/PararRemedio.test.tsx
```

Esperado: código diferente de 0. Motivo: a tela de parar não existe.

- [x] **Step 3: Implementar**

- Os motivos usam o componente `Radio` do projeto, com os quatro textos da spec.
- A dose vencida vem de `usarDoses`, de hoje e de ontem. A compra em curso vem de `usarReposicoes`.
- O botão principal fica por último.
- Depois de parar, invalide remédios, doses e reposições.

- [x] **Step 4: Executar e confirmar que passa**

```bash
npm --prefix app test -- app/src/telas/PararRemedio.test.tsx app/src/telas/FichaDoRemedio.test.tsx app/simulado/simulado.test.ts && npm --prefix app run tipos && npm --prefix app run telas:atualizar && .sancho/venv/bin/python ../../../.claude/skills/sem-plastico/scripts/verificar_tela.py --telas remedio-parar --config sancho-telas.json --saida .sancho/2026-12-30-parar-de-usar/parar
```

Esperado: código 0, com os casos do Step 1 verdes.

- [x] **Step 5: Entregar**

Liste os caminhos de Files. Não marque checkbox e não commite.

> nota: Task 19 em `7903f35`, com o texto da compra em `b4f6092`. A tela recebe a ficha já lida, e não o `id`. A rota
> cuida da leitura. Reversível.

> nota: prova da Task 19. O portão de tela aprovou `remedio-parar` em sete tamanhos, com uma configuração fora do
> repositório. O e2e para o remédio no navegador, contra o servidor real. Falta prova em aparelho Android e com a letra
> grande do sistema.

---

## Self-Review

- [ ] Todo `### Task N` usa a palavra inglesa `Task`.
- [ ] Toda task tem `Papel`, `Verificação`, `Aprovação`, `Fontes`, `Files` e `Interfaces`.
- [ ] Task com arquivo de interface tem `Tela`, com ids do `sancho-telas.json`.
- [ ] Todo Step 1 lista os casos com nome, entrada e saída esperada.
- [ ] Nenhuma task traz código de teste ou de implementação.
- [ ] Nenhuma task depende de arquivo que nenhuma task anterior criou.
- [ ] Nenhuma task depois da Task 2 lista arquivo de aceite em `Files`.
- [ ] Nenhuma task de servidor lista arquivo de `app/`. A Task 1 é a exceção, porque é o contrato.
- [ ] RF-39 a RF-67 aparecem em pelo menos uma task.
- [ ] RF-66 e RF-67 têm caso próprio, com o id no nome.
