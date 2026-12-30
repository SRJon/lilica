# Artefato corrigido: parar de usar um remédio

## Fatos do sistema atual

- As doses do dia são calculadas de `prescricoes`. Lembrete, atraso, previsão, reposição e aviso de frasco partem delas.
- `prescricoes.encerrada_em` é o instante em que a prescrição para. No dia desse instante, ela não gera mais dose. Hoje, só a troca com `comecar_agora` grava esse campo, sempre com `substituida_por`.
- Toda transação de dose, estoque ou prescrição trava antes a linha de `remedios`.
- O app guarda a dose sem rede e a envia depois com `origem: fila`. O envio na hora leva `origem: na_hora`.
- O app instalado conhece dois 409: `conferir_antes`, com texto fixo, e `fora_do_limite`, que mostra na tela o `detalhe` do servidor. Nos dois, ele repete o envio com a confirmação.
- `alteracoes` guarda autor, motivo, valor antigo e valor novo, e recusa UPDATE e DELETE.

## Banco

Migração `00005`, só com colunas novas em `remedios`: `parado_em timestamptz`, `parado_por uuid`, `parado_motivo text` e `voltou_em timestamptz`. As três primeiras existem juntas ou nenhuma existe. `voltou_em` exige `parado_em` e não é anterior a ele. Todo remédio existente fica com as quatro nulas.

O remédio está parado quando `parado_em` tem valor e `voltou_em` é nulo. As colunas guardam a última parada. O histórico guarda todas.

## Parar

`POST P/remedios/{remedio}/parar`, com `id` e `motivo`. Responsável e cuidadora podem. O motivo é obrigatório, com até 500 caracteres. Numa transação, com o remédio travado e a hora lida depois da trava:

1. Se o `id` já está em `alteracoes`, para o mesmo autor e remédio, ou se o remédio já está parado, devolve a ficha atual e nada muda. O `id` do envio é o id da linha do histórico.
2. Grava as três colunas, com `voltou_em` nulo.
3. Grava `encerrada_em = parado_em` em toda prescrição não encerrada do remédio que valeria hoje ou depois. `fim` e `substituida_por` não mudam.
4. Grava o histórico, com o remédio como item e `parado_em` nos dois valores.
5. Avalia a reposição. Sem consumo, a que está em curso vira `dispensada`.
6. Enfileira o push `remedio_parado` para todos os membros ativos, menos o autor, no lugar do aviso comum do histórico.

| Item | Depois da parada |
|---|---|
| Dose de hoje sem registro | sai da lista e dos avisos |
| Dose sem registro das 24 horas antes da parada, mesmo de ontem | sai da lista e dos avisos. A ficha a mostra em "Ficou sem registro antes da parada", com o botão "Registrar" |
| Dose já relatada, de qualquer dia | continua na lista |
| Reposição em curso | `dispensada` |
| Frasco aberto | continua aberto, sem aviso de vencimento |
| Conflito sem resposta | continua aberto, com resposta e baixa como hoje |
| Saldo | não muda. Entrada, contagem e abertura continuam aceitas |

Em remédio parado, alterar ou voltar prescrição devolve 409 `remedio_parado`. Prescrição nova também, sem `voltar: true`. A correção de nome e dados continua aceita.

## Voltar: dois caminhos com intenção explícita

**Desfazer**, até 24 horas depois de `parado_em`: `POST P/remedios/{remedio}/desfazer-parada`, com `id`. Grava `voltou_em` e apaga o `encerrada_em` das prescrições em que ele é igual a `parado_em`. A dose volta como era. Depois de 24 horas, devolve 409 `prazo_encerrado` e nada muda. A tela, então, passa a oferecer a volta com dose.

**Voltar com dose**, a qualquer tempo: a rota de prescrição nova que já existe aceita `voltar: true`. A mesma transação grava a prescrição e `voltou_em`. Até ela terminar, o remédio continua parado. Remédio que já não está parado devolve 409 `remedio_em_uso`. As prescrições antigas continuam encerradas.

Regras comuns:

- Responsável e cuidadora podem. O motivo do histórico é fixo.
- A repetição do mesmo `id` devolve o que já foi gravado.
- Se outro remédio em uso tem o mesmo nome, sem contar maiúscula nem espaço das pontas, devolve 409 `nome_repetido`. A pessoa confirma com `confirma_nome: true`.
- A reposição é avaliada de novo. A dispensada não reabre: se faltar remédio, nasce outra.
- O push `remedio_voltou` vai para todos, menos o autor. É um push só por ação.

Dose com horário entre `parado_em` e `voltou_em`, depois de desfazer: volta à lista na situação `conferir_antes`, e não como atrasada. Registrar na hora pede a confirmação. O app novo escreve `O remédio estava parado neste horário. Confira antes de dar.` A dose vencida antes da parada volta como atrasada.

## Dose que chega depois da parada

Prescrição encerrada pela parada é a que tem `encerrada_em` e não tem substituta, ou a que tem `encerrada_em` igual ao `parado_em` do remédio.

- Pela fila: o servidor grava a dose e baixa o estoque, até `fim_previsto`. Vale também depois que o remédio voltou com outra dose. Nesse caso, a regra atual põe as pendentes do dia em `conferir_antes`.
- Na hora, com `ocorrido_em` anterior à parada: grava, sem pergunta.
- Na hora, dose `dada` com `ocorrido_em` igual ou posterior à parada: 409 `fora_do_limite`, com o detalhe `Este remédio parou de ser usado às 10h05, por Ana.` A confirmação `fora_do_limite` passa a valer nesse caso também na dose com horário.
- A dose com `ocorrido_em` igual ou posterior à parada, confirmada ou da fila, fica marcada `fora_do_limite`, e o responsável e o plantão recebem o push que já existe para isso. A linha do tempo já escreve `Fora do limite da prescrição`.
- Recusada ou não dada: grava, sem pergunta.

## Cadastro errado e cadastro repetido

- Não há rota de apagar. O cadastro errado para como os outros, com o motivo `Foi cadastrado errado`.
- No app novo, cadastrar um nome igual ao de remédio parado mostra antes: `Este remédio está parado.`, com os botões `Voltar a usar` e `Cadastrar outro`.

## Push

| Tipo | Título | Corpo |
|---|---|---|
| `remedio_parado` | Remédio parado | Um remédio parou de ser usado. Confira no app antes da próxima dose. |
| `remedio_voltou` | Remédio de volta | Um remédio voltou a ser usado. Confira no app antes da próxima dose. |

## Contrato e app instalado

- `GET P/remedios` mantém `itens`, só com os remédios em uso, e ganha `parados`.
- A ficha e a lista ganham `parado`: nulo, ou `em`, `por`, `motivo`, `desfaz_ate`, `prescricoes` e `sem_registro`.
- O app instalado ignora os campos novos. O push de tipo desconhecido abre a tela Hoje. O texto do push chega completo, porque vem do servidor.
- O app novo trata `parados` e `parado` ausentes como nenhum.

## Telas

- Ficha em uso: "Parar de usar" é uma linha própria, depois de "Dados do remédio", fora da primeira tela.
- Tela "Parar de usar": nome do remédio, doses que deixam de ser cobradas, dose vencida sem registro com o botão "Registrar antes", saldo guardado e compra que será dispensada. Motivo em quatro opções: "O médico mandou parar", "O tratamento acabou", "Foi cadastrado errado" e "Outro motivo", com texto. O botão final traz o nome: "Parar Losartana 50 mg". Sem internet, a tela não envia nem guarda na fila.
- Ficha parada: no topo, quem parou, quando e por quê. "Desfazer", até 24 horas, com a dose que volta. "Voltar com outra dose" abre o cadastro de dose e horários, com a dose de antes só para leitura. Abaixo, "Ficou sem registro antes da parada".
- Remédios: grupo "Parados" recolhido no fim da lista, com a quantidade.
- Hoje: por 24 horas, uma linha diz qual remédio parou, quem parou e a hora, com link para a ficha.

## Publicação e caminho de volta

A publicação tem duas etapas:

1. Migração e servidor com todas as regras acima, sem a rota `parar`. Nada para ainda.
2. Rota `parar` e app novo.

- O comando de volta retorna uma versão. Da etapa 2 ele cai na etapa 1, que já aceita a dose da fila, já esconde a dose de remédio parado e já recusa prescrição em remédio parado.
- A versão de antes da etapa 1 sobe com as colunas novas no banco. Ela também não cobra dose de hoje de remédio parado, mas recusa a dose da fila dele. Só se chega nela por duas voltas, e o comando não faz isso.
- As colunas ficam no banco. A remoção é manual, com perda da última parada: `ALTER TABLE remedios DROP COLUMN voltou_em, DROP COLUMN parado_motivo, DROP COLUMN parado_por, DROP COLUMN parado_em;`
- Quem voltou para antes da etapa 1 e cadastrou dose em remédio parado executa este comando antes de subir de novo:

```sql
UPDATE remedios r SET voltou_em = now()
FROM pacientes c
WHERE c.id = r.paciente_id AND r.parado_em IS NOT NULL AND r.voltou_em IS NULL
  AND EXISTS (
    SELECT 1 FROM prescricoes p
    WHERE p.paciente_id = r.paciente_id AND p.remedio_id = r.id AND p.encerrada_em IS NULL
      AND (p.fim IS NULL OR p.fim >= (now() AT TIME ZONE c.fuso)::date));
```
