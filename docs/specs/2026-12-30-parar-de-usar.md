<!-- gerado de docs/specs/2026-12-30-parar-de-usar.html
     sha256 da fonte: e636a0ba8edf5f21
     em: 2026-12-30T10:48
     NAO ESCREVA NESTE ARQUIVO. Altere o HTML e regenere. -->

# Lilica: parar de usar um remédio — contrato de máquina

## Objetivo

A equipe para um remédio com motivo, desfaz em até 24 horas e volta a usar com dose nova.

## Restrições globais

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

Fora do escopo: pausa com data marcada, parada de vários remédios, junção de cadastros e parada sem internet.

## Termos

| Termo | Sentido |
|---|---|
| parada aberta | linha de `paradas` com `voltou_em` nulo. O remédio está parado |
| parada desfeita | parada com `desfeita` verdadeiro. A mesma dose voltou |
| volta com dose nova | parada com `voltou_em` preenchido e `desfeita` falso |
| intervalo da parada | de `parado_em`, inclusive, até `voltou_em`, exclusive |
| dose sem registro | dose sem nenhum relato válido |

## Modelo de dados

A migração é `backend/db/migrations/00005_paradas.sql`. Nenhuma linha existente se altera.

```sql
CREATE TABLE paradas (
  id          uuid PRIMARY KEY,
  paciente_id uuid NOT NULL REFERENCES pacientes (id),
  remedio_id  uuid NOT NULL,
  autor_id    uuid NOT NULL REFERENCES usuarios (id),
  motivo      text NOT NULL CONSTRAINT paradas_motivo_preenchido CHECK (btrim(motivo) <> ''),
  parado_em   timestamptz NOT NULL,
  voltou_em   timestamptz,
  voltou_por  uuid REFERENCES usuarios (id),
  desfeita    boolean NOT NULL DEFAULT false,
  CONSTRAINT paradas_chave_do_remedio UNIQUE (paciente_id, remedio_id, id),
  CONSTRAINT paradas_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id),
  CONSTRAINT paradas_volta_completa
    CHECK (num_nonnulls(voltou_em, voltou_por) IN (0, 2) AND voltou_em > parado_em),
  CONSTRAINT paradas_desfeita_exige_volta CHECK (NOT desfeita OR voltou_em IS NOT NULL)
);
CREATE UNIQUE INDEX paradas_uma_aberta ON paradas (remedio_id) WHERE voltou_em IS NULL;
ALTER TABLE prescricoes
  ADD COLUMN parada_id uuid,
  ADD CONSTRAINT prescricoes_parada_do_remedio
    FOREIGN KEY (paciente_id, remedio_id, parada_id) REFERENCES paradas (paciente_id, remedio_id, id),
  ADD CONSTRAINT prescricoes_parada_encerra CHECK (parada_id IS NULL OR encerrada_em IS NOT NULL);
```

- `parada_id` guarda o que o desfazer reabre. O desfazer limpa `encerrada_em` e `parada_id` dessas linhas.
- A parada encerra só prescrição ativa ou futura. A já encerrada por uma troca fica como está.
- `paradas` entra em `tabelas` de `backend/internal/dados/dados.go`, depois de `prescricoes` e antes de `remedios`.

## API

`P` é `/api/pacientes/{paciente}`.

| Rota | Entrada | Efeito, numa transação |
|---|---|---|
| `POST P/remedios/{remedio}/paradas` | `id`, `motivo` | grava a parada, encerra as doses, grava o histórico, avalia a reposição e enfileira o push |
| `POST P/remedios/{remedio}/paradas/{parada}/desfazer` | `confirma_nome`, opcional | grava a volta com `desfeita` e reabre as doses daquela parada |
| `POST P/remedios/{remedio}/prescricoes` | ganha `parada` e `confirma_nome`, opcionais | com `parada`, grava a volta e a dose nova juntas |
| `GET P/remedios` | nenhuma | `itens` só com os em uso, e `parados` |
| ficha do remédio | nenhuma | ganha `parada` e `sem_registro` |

As duas primeiras rotas devolvem a ficha atual. A parada nova volta 201, e a repetida volta 200. O desfazer volta 200.

Os nomes abaixo completam o contrato:

| Esquema | Campo novo |
|---|---|
| `Parada` | `id`, `autor`, `parado_em`, `motivo`, `desfazer_ate` e `prescricoes`, com as que ela encerrou |
| `ListaDeRemedios` | `parados`, com `id`, `nome` e `parada` sem as prescrições, da mais nova para a mais antiga |
| `FichaDoRemedio` | `parada`, nula ou preenchida, e `sem_registro`, lista de `DoseDoDia` |
| `DoseDoDia` | `conferir_por`: `parada`, `mudanca` ou nulo. Diz por que a dose está em `conferir_antes` |

Com os dois motivos, `conferir_por` vale `parada`. A dose adiantada da RF-66 usa `mudanca`. O contrato do commit `a40e4bc` criou o campo.

| Caso | Resposta |
|---|---|
| Prescrição nova, alterada ou devolvida em remédio parado, sem `parada` | `409 remedio_parado` |
| Desfazer ou voltar numa parada já encerrada pela volta com dose nova | `409 remedio_em_uso` |
| Voltar com dose nova numa parada já desfeita | `409 remedio_em_uso` |
| Desfazer depois de 24 horas | `409 prazo_encerrado` |
| Volta com outro remédio em uso de mesmo nome, sem `confirma_nome` | `409 nome_repetido` |
| Mesmo id, de outra pessoa ou outro remédio | `409 id_em_uso` |
| Parada de outro remédio ou de outro paciente | `404 nao_encontrado` |
| Parar sem motivo | `422 entrada_invalida`, com `motivo` no detalhe |
| Reenvio com o mesmo id e o mesmo autor | 200, sem segundo histórico nem segundo push |

## Textos de push

O texto é fixo. Ele vai a todos os membros ativos, menos ao autor. O `conferir_parada` vai a toda a equipe.

| Tipo | Título | Texto |
|---|---|---|
| `remedio_parado` | `Remédio parado` | `Um remédio parou de ser usado. Confira no app antes da próxima dose.` |
| `remedio_voltou` | `Remédio de volta` | `Um remédio voltou a ser usado. Confira no app antes da próxima dose.` |
| `conferir_parada` | `Conferir uma dose` | `Um remédio voltou a ser usado e há dose sem registro. Confira no app se alguém já deu.` |

- O push de parada e o de volta substituem o `prescricao_alterada`.
- A volta vale para o desfazer e para a dose nova.

## Requisitos funcionais

### RF-39 — Parar

Parar um remédio tira as doses dele da tela Hoje. A reposição em curso fica dispensada. O saldo continua igual, e o frasco aberto continua aberto, sem aviso de vencimento.

### RF-40 — Dose sem registro some

Dose sem registro de remédio parado não aparece na lista e não gera aviso. Vale para hoje e para ontem. O caso das 23h com parada à 0h10 tem teste. A dose já registrada continua na lista.

### RF-41 — Ficou sem registro

A ficha parada mostra as doses vencidas de hoje e de ontem sem registro, contadas da parada. O registro com hora anterior à parada grava sem pergunta.

Depois da volta com dose nova, a ficha em uso mostra essas mesmas doses, até alguém registrar. A lista e os avisos não as cobram.

### RF-42 — Dose da fila

Dose dada, enviada pela fila depois da parada, grava uma vez e baixa uma vez. Vale com o remédio parado, desfeito e de volta com dose nova. O limite é o último dia previsto da prescrição.

| Envio | Efeito |
|---|---|
| Da fila, com hora anterior à parada | grava e baixa |
| Da fila, com hora igual ou posterior | grava, baixa, marca fora do limite e avisa o responsável e o plantão |
| Na hora, com hora anterior | grava e baixa, sem pergunta |
| Na hora, dada, com hora igual ou posterior | `409 fora_do_limite`. Confirmada, grava, baixa, marca e avisa |
| Recusada ou não dada | grava, sem pergunta |

A dose da fila que chega depois da volta com dose nova segue a regra atual. As pendentes do dia ficam em `conferir_antes`.

### RF-43 — Dose na hora, depois da parada

Dose dada na hora, com hora posterior à parada, recebe `409 fora_do_limite`. O detalhe segue a forma `Este remédio parou de ser usado às 10h05, por Ana.` Confirmada, grava, marca e avisa.

Se a parada não foi hoje, no fuso da família, o detalhe diz o dia. A forma é `Este remédio parou de ser usado em 28 de dezembro, às 10h05, por Ana.`

A dose só se necessário também pode ferir o intervalo ou o máximo do dia. Nesse caso, o detalhe traz as duas frases, com a da parada primeiro. Uma confirmação `fora_do_limite` vale para as duas.

### RF-44 — Desfazer

Desfazer em até 24 horas devolve a mesma dose e os mesmos horários. Com 24 horas e um segundo, devolve `409 prazo_encerrado` e nada se altera.

### RF-45 — Dose dentro da parada desfeita

Depois de desfazer, a dose com horário no intervalo de qualquer parada desfeita aparece como `conferir_antes`. Ela não gera lembrete nem aviso de atraso comum, salvo depois de um registro anulado. A tela diz `O remédio estava parado neste horário. Confira antes de dar.` A dose vencida antes da parada volta como `atrasada`, com os avisos comuns.

### RF-46 — Desfazer com tela velha

Desfazer uma parada já encerrada pela volta com dose nova devolve `409 remedio_em_uso`. Só a dose nova fica ativa.

### RF-47 — Voltar com dose nova

A volta e a dose nova entram na mesma transação. Se a dose é inválida, o remédio continua parado.

### RF-48 — Recusa em remédio parado

Prescrição nova ou alterada em remédio parado, sem o id da parada, devolve `409 remedio_parado`. A correção de nome e dados do remédio continua aceita.

### RF-49 — Nome repetido

Voltar com outro remédio de mesmo nome em uso devolve `409 nome_repetido`. Vale para o desfazer e para a dose nova. Com `confirma_nome`, grava.

### RF-50 — Conflito em remédio parado

Conflito sem resposta de remédio parado aceita resposta. A resposta `foi dose a mais` baixa o estoque.

### RF-51 — Reenvio e paradas concorrentes

Repetir o envio de parar ou de desfazer não cria segunda linha no histórico nem segundo push. Duas paradas ao mesmo tempo criam uma só.

### RF-52 — Motivo e histórico

Parar sem motivo é recusado. Parada e volta ficam no histórico, com autor e hora.

| Ação | `motivo` | `item_tipo` | Valores |
|---|---|---|---|
| Parar | o motivo da pessoa | `remedio` | `parado_em` nulo no antigo e a hora no novo |
| Voltar ou desfazer | `voltou a ser usado` | `remedio` | `parado_em` com a hora no antigo e nulo no novo |

### RF-53 — Push da parada e da volta

O push de parada e o de volta vão a todos os membros ativos, menos ao autor. O texto não leva nome de remédio nem de pessoa.

### RF-54 — Exportação e exclusão

A exportação traz as paradas. A exclusão dos dados da família também exclui as paradas.

### RF-55 — App instalado

O app instalado lista só os remédios em uso. Ele registra dose de remédio parado depois da pergunta.

### RF-56 — Tela de parar

A tela mostra o nome do remédio no botão, não envia sem motivo e não usa a fila sem internet.

### RF-57 — Versão anterior do servidor

O servidor da versão anterior sobe com a migração `00005` aplicada.

### RF-58 — Troca antes da parada

O caso é trocar a prescrição A por B com `comecar_agora`, parar e desfazer. Só B fica ativa.

- Durante a parada, nenhuma dose de A ou B sem registro aparece, nem a de ontem.
- O mesmo vale depois da volta com dose nova.
- A regra da lista olha a data de criação da prescrição e a parada não desfeita do remédio. Ela não depende de `parada_id`.

### RF-59 — Push `conferir_parada`

O caso é parar às 7h55 e desfazer às 8h05, com a dose das 8h sem registro. Às 8h20, toda a equipe recebe `conferir_parada`.

- O push sai mesmo que outro remédio das 8h já tenha gerado aviso.
- Sai uma vez por parada, mesmo com várias doses.
- Com o registro antes das 8h20, não sai.

### RF-60 — Virada do dia

O push `conferir_parada` também sai quando a dose, o desfazer e o aviso caem em dias diferentes. A busca começa no dia da parada.

### RF-61 — Duas voltas concorrentes

Duas voltas concorrentes na mesma parada gravam uma prescrição ativa. A segunda recebe `409 remedio_em_uso`.

### RF-62 — Reenvio da volta

Reenviar a volta com o mesmo id devolve 200 e a prescrição gravada. Não nasce segunda linha no histórico nem segundo push.

### RF-63 — Prescrição concorrente com a parada

Prescrição nova concorrente com a parada termina encerrada por ela ou recusada com `409 remedio_parado`. O remédio parado nunca fica com dose ativa.

### RF-64 — Etapa 1 sem a rota de parar

O app da etapa 1 mostra uma parada gravada no banco, desfaz dentro do prazo e volta com dose nova.

### RF-65 — Volta no mesmo dia

Dose das 8h dada, parada às 10h e volta às 11h com 8h e 20h. Hoje mostra a das 8h dada e a das 20h pendente.

### RF-66 — Dose adiantada

Dose das 12h dada às 9h50, parada às 10h e volta às 11h com 12h. A nova das 12h aparece como `conferir_antes`. Com 20h na dose nova, as duas recebem lembrete e aviso de atraso comuns.

O consenso não julgou este requisito. Ele tem teste próprio, com o id no nome.

### RF-67 — Anulação depois do push

Dose de parada desfeita, registrada e anulada depois do `conferir_parada`, gera o aviso de atraso comum, uma vez por anulação. O alcance de 24 horas dessa dose conta da volta, e não do horário dela. Depois disso, nenhum aviso sai.

O consenso não julgou este requisito. Ele tem teste próprio, com o id no nome.

## Regras das telas

- Remédio parado sai da lista em uso e entra no grupo `Parados`, recolhido no fim, com a quantidade.
- A tela Hoje mostra o remédio que parou, quem parou e a hora, com link para a ficha. A linha dura 24 horas.
- Os motivos são quatro: `O médico mandou parar`, `O tratamento acabou`, `Foi cadastrado errado` e `Outro motivo`, com texto.
- A tela de parar mostra a dose vencida com `Registrar antes`, e avisa quando há compra em curso.
- Se a rota de parar responde 404, a tela diz `Não foi possível parar agora. O remédio continua em uso.`
- O cadastro com nome igual ao de um remédio parado mostra `Este remédio está parado.` Os botões são `Voltar a usar` e `Cadastrar outro`.
- A ficha parada mostra `Ficou sem registro antes da parada`, com o botão `Registrar`.
- A ficha em uso mostra as doses do intervalo da parada desfeita até alguém registrar.

## Contrato de tela

A ficha em uso usa o id `remedio-ficha`, que já existe. Nela, `Parar de usar` é uma linha depois de `Dados do remédio`, fora da primeira dobra.

| Id | Tela e papel | Ação principal | Sem rolar | Estados |
|---|---|---|---|---|
| `remedio-parado`, `remedio-parado-prazo` | Ficha parada. Todos entendem e trazem de volta | `Desfazer` até 24 horas. Depois, `Voltar a usar` | quem parou, quando, por quê e a dose que volta | dentro do prazo, prazo encerrado, nome repetido, dose sem registro |
| `remedio-voltar` | Voltar a usar. Todos cadastram a dose nova | `Voltar a usar`, no formulário de dose e horários | nome do remédio e dose de antes, só para leitura | erro, remédio já em uso, nome repetido |
| `remedios-parados` | Remédios. Todos consultam | a atual da lista | remédios em uso | nenhum em uso, muitos parados |
| `hoje-parado` | Hoje. Todos registram dose | a atual da tela | linha com remédio parado, autor e hora | um parado, vários parados |
| `remedio-parar` | Parar de usar. Todos leem e param | `Parar` com o nome do remédio | nome do remédio e doses que saem da cobrança | carregando, dose vencida, compra em curso, sem internet, erro, nome longo |

No celular, cada tela usa uma coluna, com o botão principal por último.

## Publicação

1. Etapa 1: migração, servidor com todas as regras e telas que leem ou encerram uma parada. Nada para ainda.
2. Etapa 2: a rota de parar, num commit próprio, e depois a tela de parar.

A etapa 2 sai depois dos testes da etapa 1, com uma parada gravada direto no banco de teste.

## Caminho de volta

- Da etapa 2, o comando de volta cai na etapa 1. Ela aceita a dose da fila e mantém o remédio parado.
- Voltar para antes da etapa 1 exige ação manual. Alguém pode cadastrar dose num remédio parado.
- Antes de subir de novo, este comando registra a volta, com o autor da dose. A segunda execução não repete o histórico.

```sql
WITH volta AS (
  SELECT DISTINCT ON (d.id) d.id, p.autor_id, p.criada_em
  FROM paradas d
  JOIN pacientes c ON c.id = d.paciente_id
  JOIN prescricoes p ON p.paciente_id = d.paciente_id AND p.remedio_id = d.remedio_id
  WHERE d.voltou_em IS NULL AND p.encerrada_em IS NULL AND p.criada_em > d.parado_em
    AND (p.fim IS NULL OR p.fim >= (now() AT TIME ZONE c.fuso)::date)
  ORDER BY d.id, p.criada_em
), fechada AS (
  UPDATE paradas d SET voltou_em = v.criada_em, voltou_por = v.autor_id
  FROM volta v WHERE d.id = v.id
  RETURNING d.*
)
INSERT INTO alteracoes (paciente_id, remedio_id, autor_id, motivo, item_tipo, item_id, valor_antigo, valor_novo)
SELECT paciente_id, remedio_id, voltou_por, 'voltou a ser usado', 'remedio', remedio_id,
       jsonb_build_object('parado_em', parado_em), jsonb_build_object('parado_em', NULL)
FROM fechada;
```

## Itens sem julgamento do consenso

| Item | Regra | Requisito |
|---|---|---|
| Defeito A | só a dose dentro da parada desfeita troca de aviso | RF-45, RF-66 |
| Defeito B | a anulação devolve a dose ao aviso de atraso comum | RF-67 |
| Defeito C | a lista segue a parada não desfeita, e não `parada_id` | RF-58 |

A evidência está em `docs/geth/2026-12-30-parar-de-usar/`.

## Fontes

nenhuma

## Critérios de aceite

- Os testes `TestRF39` a `TestRF67` em `backend/internal/aceite` passam, com exceção de RF-56 e RF-57.
- RF-56 tem teste em `app/src/telas/PararRemedio.test.tsx`.
- RF-57 tem teste em `backend/internal/banco/paradas_test.go`.
- RF-64 tem teste em `backend/internal/aceite`, na parte do servidor, e nas telas da ficha e da volta.
- `TestRF66` e `TestRF67` existem com o id no nome.
- `bash backend/contrato/comparar.sh` sai com código 0.
- As telas do contrato passam no `verificar_tela.py`.
