# Rodada 2: julgamento do geth

Placar: 9 REFUTADO, 1 MANTIDO (#2). A correção criou 4 defeitos: dois P0, um P1 e um P2. Os três que bloqueiam e a #2 se resolvem com regra escrita no artefato.

Limite: li `requisito.md`, `rodada2.md` e `artefato-2.md`. Não abri o código. Aceitei os fatos do legion como citados.

## Objeções da rodada 1

**REFUTADO #1.** Atende (a) e (b): "A mesma transação grava a prescrição e `voltou_em`. Até ela terminar, o remédio continua parado."

**MANTIDO #2.** O critério pede tirar a cobrança de toda dose sem registro, "de qualquer dia", e a regra só tira a "das 24 horas antes da parada".
- A própria resposta diz que a tela Hoje mostra hoje e ontem. Com parada hoje às 14h, a dose de ontem às 8h está a 30 horas. Ela fica fora do recorte e dentro do período da tela.
- O que fecha: trocar o recorte por "toda dose sem registro de remédio parado, de qualquer dia, sai da lista e dos avisos". A outra saída é um teste que mostre que a dose de ontem às 8h não aparece como dose a dar.

**REFUTADO #3.** A versão alcançada pelo comando de volta passou a ser a etapa 1, que aceita prescrição com `encerrada_em` que "não tem substituta" e, pela fila, "grava a dose e baixa o estoque".
- Ressalva: a prova é regra escrita, não teste. O código atual falha no critério (422), e o artefato declara isso. O teste descrito na objeção precisa passar na etapa 1 antes de publicar a etapa 2.

**REFUTADO #4.** A intenção virou rota (`desfazer-parada` ou prescrição com `voltar: true`), e o desfazer vencido "devolve 409 `prazo_encerrado` e nada muda".

**REFUTADO #5.** A dose do intervalo "volta à lista na situação `conferir_antes`, e não como atrasada", com o texto `O remédio estava parado neste horário. Confira antes de dar.`
- Ressalva: o artefato não escreve que essa dose também fica fora dos avisos de atraso. Li "não como atrasada" como incluindo o aviso. Vale escrever.

**REFUTADO #6.** A checagem existe na volta: outro remédio em uso com o mesmo nome "devolve 409 `nome_repetido`", e a regra é comum aos dois caminhos.

**REFUTADO #7.** A tabela "Push" declara dois tipos com textos distintos, "parou de ser usado" e "voltou a ser usado", sem nome de remédio nem de pessoa.

**REFUTADO #8.** A ficha parada mostra "Ficou sem registro antes da parada", com o botão "Registrar", e o servidor "grava, sem pergunta" o fato anterior à parada.

**REFUTADO #9.** O código virou `fora_do_limite`, "que mostra na tela o `detalhe` do servidor". A execução citada em `FolhaDeDose.tsx:773-779` mostra o texto verdadeiro e o reenvio com o mesmo id.

**REFUTADO #10.** O SQL está escrito, com a condição `p.encerrada_em IS NULL` e o corte por `fim`.

## Defeitos novos

### Novo 1: desfazer depois que o remédio já voltou deixa duas prescrições ativas

Severidade: **P0**

Evidência: "Grava `voltou_em` e apaga o `encerrada_em` das prescrições em que ele é igual a `parado_em`." O 409 `remedio_em_uso` só está escrito no parágrafo "Voltar com dose". O desfazer só declara o limite de 24 horas.

Cenário:
1. O remédio para às 10h. Ana e Bia estão com a ficha parada aberta.
2. Às 11h, Ana usa "Voltar com outra dose". A prescrição nova nasce, e a antiga continua com `encerrada_em` igual a `parado_em`.
3. Às 11h05, Bia toca em "Desfazer" na tela velha, com um `id` novo e dentro das 24 horas.
4. O servidor apaga o `encerrada_em` da prescrição antiga.
5. A dose antiga e a nova ficam ativas juntas, e a equipe dá as duas.

O que resolveria: regra que faça `desfazer-parada` exigir `voltou_em` nulo, conferido depois da trava, e devolver 409 `remedio_em_uso` sem mudar nada. A repetição do mesmo `id` é conferida antes disso.

### Novo 2: na volta com dose, a dose antiga sem registro reaparece como atrasada

Severidade: **P0**

Evidência: a dose anterior à parada sai da lista porque o remédio está parado. O último parágrafo de "Voltar" só define a situação das doses "depois de desfazer". Para a volta com dose, o artefato não diz nada.

Cenário:
1. A dose das 23h de ontem ficou sem registro. O remédio para à 0h10, e ela sai da lista.
2. Às 9h o médico manda voltar com outra dose. A volta grava `voltou_em`, e o remédio deixa de estar parado.
3. A prescrição antiga foi encerrada hoje, e o encerramento só tira as doses do dia da parada. A das 23h de ontem continua sendo gerada.
4. Ela volta como atrasada, com aviso, ao lado da dose nova. A cuidadora pode dar as duas.
5. Se a implementação esconder essa dose, o problema é outro. `parado` fica nulo, `sem_registro` some da ficha, e não há mais onde registrar.

O que resolveria: regra que mantenha fora da lista e dos avisos, mesmo depois da volta com dose, a dose sem registro de prescrição encerrada pela parada. A mesma regra mantém o botão "Registrar" na ficha em uso.

### Novo 3: a segunda parada apaga o intervalo da primeira

Severidade: **P1**

Evidência: "As colunas guardam a última parada" e, no parar, "Grava as três colunas, com `voltou_em` nulo". A situação `conferir_antes` depende só desse par de colunas.

Cenário:
1. O remédio para por engano às 13h e é desfeito às 15h. A dose das 14h volta como `conferir_antes`.
2. Às 16h ele para de novo, e às 17h é desfeito.
3. As colunas agora guardam das 16h às 17h. A dose das 14h passa a ser "vencida antes da parada".
4. Ela volta como atrasada, sem dizer que o remédio estava parado às 14h. A cuidadora a dá perto da próxima.

O caso é raro. O custo está em corrigir depois, porque um intervalo só em coluna pede outra migração.

O que resolveria: calcular os intervalos por `alteracoes`, que "guarda todas", ou uma decisão explícita de aceitar o risco para duas paradas em menos de 24 horas.

### Novo 4: o SQL de volta grava a volta sem deixar histórico

Severidade: **P2**

Evidência: o `UPDATE remedios r SET voltou_em = now()` não insere em `alteracoes`, e o artefato afirma que "O histórico guarda todas".

Cenário:
1. A API volta para antes da etapa 1, e alguém cadastra dose num remédio parado.
2. Antes de subir de novo, o operador executa o comando.
3. O remédio volta a aparecer em uso. O histórico mostra a parada e nunca mostra a volta.

O que resolveria: inserir a linha em `alteracoes` na mesma transação do comando, ou declarar no artefato que essa volta fica sem histórico.

---

# Resposta do proponente, depois do veredito

O geth não julgou as correções abaixo. A forma final está em `docs/specs/2026-12-30-parar-de-usar.html`.

| Ponto | Resposta |
|---|---|
| Objeção 2 | Aceita com o critério literal: toda dose sem registro, de qualquer dia, sai da lista e dos avisos |
| Novo 1 | O desfazer leva o id da parada e exige que ela esteja aberta |
| Novo 2 | A dose fica presa à parada por `prescricoes.parada_id`, mesmo depois da volta com dose nova |
| Novo 3 | A tabela `paradas` guarda uma linha por parada |
| Novo 4 | O comando de reparo grava a volta em `alteracoes` |

O DDL, o reparo e o comando que desfaz a migração foram executados no PostgreSQL de teste. A versão atual do servidor sobe com a migração `00005` já registrada no banco. As regras de negócio ainda não têm código nem teste.
