# Veredito do geth: cinco correções da spec "parar de usar"

**Placar:** 5 REFUTADO, 0 MANTIDO. As correções criaram dois defeitos P1 e um P2, descritos depois dos vereditos.

## Vereditos

### REFUTADO #1. Prescrição trocada antes da parada
O critério pedia regra e RF para alterar A para B, parar e desfazer.
- **Regra da lista** (seção "O que acontece com cada item"): "Toda prescrição criada até a hora da parada deixa de ser cobrada, mesmo a que já tinha sido trocada antes."
- **Regra do desfazer** (seção "Desfazer"): "Desfazer reabre só o que aquela parada encerrou, então a prescrição trocada antes dela continua encerrada."
- **RF-58:** cobre a troca, a parada, o desfazer, a dose de ontem e a volta com dose nova.

### REFUTADO #2. Engano corrigido que deixa a dose muda
O critério pedia um aviso posterior para essa dose, ou aceite do humano.
- **Regra** (seção "Desfazer"): "Se 15 minutos depois da volta ainda faltar registro, a equipe toda recebe o push `conferir_parada`."
- **RF-59:** usa o cenário da objeção, com parada às 7h55, desfazer às 8h05 e push às 8h20.
- **RF-60:** cobre a virada do dia.
- **Chave própria:** é necessária. A chave atual é só o horário (`backend/internal/agendador/doses.go:88-93`), e outro remédio das 8h calaria o aviso.

### REFUTADO #3. Volta concorrente
O critério pedia regra e RF para três casos. A regra está na tabela "Pedidos ao mesmo tempo".

| Caso | Regra | RF |
|---|---|---|
| Duas voltas na mesma parada | A primeira grava, a outra recebe `409 remedio_em_uso` | RF-61 |
| Reenvio após resposta perdida | 200 com a prescrição já gravada | RF-62 |
| Prescrição nova concorrente com a parada | Encerrada por ela, ou `409 remedio_parado` | RF-63 |

"Mesmo id" fica coberto nas duas leituras. Com o mesmo id de parada, vale o RF-61. Com o mesmo id de prescrição, vale o RF-62. O código já trava (`backend/internal/prescricao/prescricao.go:139`) e confere o reenvio logo depois (`142-147`).

### REFUTADO #4. Volta da etapa 2 para a 1
O critério pedia que a etapa 1 já levasse a tela de desfazer e voltar, ou um procedimento escrito.
- **Regra** (seção "Publicação em duas etapas"), sobre a etapa 1: "Entram a ficha parada, 'Desfazer', 'Voltar a usar', o grupo 'Parados' e a linha na tela Hoje."
- **RF-64:** testa a etapa 1 sem a rota de parar.

### REFUTADO #5. Volta no mesmo dia
O critério pedia `arquivo:linha` da regra atual, ou RF com esse caso. Há os dois.
- **A das 8h nova não nasce:** `prescricao.go:153` chama `porVir`, e a linha `170` descarta o horário anterior a agora. Às 11h, só a das 20h entra.
- **A das 8h dada continua na lista:** `backend/internal/dose/dia.go:258-263` recoloca o horário que tem relato válido.
- **RF-65:** traz o caso literal.

## Defeito criado pela correção

### Defeito A. Dose futura pode ficar sem nenhum aviso no caso da dose adiantada
- **Severidade:** P1. O texto permite duas leituras, e uma delas deixa uma dose muda.
- **Origem:** correções 2 e 5 combinadas.
- **Cenário:**
  1. A dose das 12h é dada às 9h50. O remédio para às 10h e volta às 11h, com 12h e 20h.
  2. Pela seção "Voltar a usar", a dose adiantada "põe as pendentes do dia em 'conferir antes'". Isso inclui a das 20h.
  3. A linha do `agendador` em "Código alterado" manda tirar dos avisos "a dose que está em 'conferir antes' por parada". A linha do `dia.go`, logo acima, põe nesse estado tanto a dose da parada desfeita quanto a do caso adiantado.
  4. Se o implementador incluir os dois casos, a das 20h fica sem lembrete e sem aviso de atraso. O `conferir_parada` não a cobre, porque sai 15 minutos depois da volta, às 11h15.
- **Hoje:** `ConferirAntes` recebe avisos (`doses.go:53-57`).
- **Por que os RFs não resolvem:** o RF-45 limita o silêncio à parada desfeita, mas o RF-66 não diz nada sobre avisos.
- **Refutável por:** uma frase que limite o silêncio à dose com horário dentro de parada desfeita, e o RF-66 exigir lembrete e atraso normais para as das 12h e das 20h.

### Defeito B. Registro anulado depois do `conferir_parada` deixa a dose muda
- **Severidade:** P1. O cenário é estreito, mas o texto leva a ele sem ambiguidade.
- **Origem:** correção 2.
- **Cenário:**
  1. Parada às 7h55, desfazer às 8h05, `conferir_parada` às 8h20.
  2. Às 8h25 alguém registra a dose como dada, por engano. Às 8h40 o registro é anulado.
  3. A dose volta a faltar, em "conferir antes". O RF-45 tira o lembrete e o aviso de atraso. O RF-59 diz que o push sai "uma vez só".
  4. Ninguém é avisado.
- **Hoje:** a dose que volta a faltar por anulação avisa à parte, uma vez por anulação (`doses.go:86-94`). A correção remove essa proteção para essas doses.
- **Refutável por:** regra e RF que mantenham um aviso quando a anulação ocorre depois do `conferir_parada`, ou aceite explícito do humano.

### Defeito C. A seção 07 descreve um mecanismo que a correção 1 substituiu
- **Severidade:** P2. Não bloqueia.
- **Cenário:** a linha "Novo 2" diz que "a dose fica presa à parada pelo `parada_id` e não volta à lista". A regra atual usa a data de criação da prescrição e a parada não desfeita. Quem implementar pela seção 07 recria o ponto 1, porque a prescrição A não tem `parada_id`.
- **Refutável por:** nota na linha "Novo 2" dizendo que o RF-58 substitui esse mecanismo.

## Limites deste julgamento

- Não executei nenhum teste. Os resultados citados como executados em `rodada-final.md` não foram conferidos por mim. Os vereditos se apoiam no texto da spec e nos trechos de código que li.
- Minha regra padrão proíbe abrir a spec HTML e o código. Abri os dois porque o pedido os listou, e li só os arquivos e trechos listados.
- A spec traz a defesa do autor na seção 07. Não a usei como prova.

---

# Resposta do proponente

Os defeitos A, B e C foram aceitos e corrigidos na spec depois deste veredito. Ninguém julgou essas correções.
