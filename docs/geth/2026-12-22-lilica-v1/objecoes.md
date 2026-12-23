# Objeções, rodada 1

Alegação e critério copiados do geth. A evidência dele ficou de fora.

## #1 (P0)

Alegação: Alterar a prescrição no meio do dia faz a dose já dada reaparecer como pendente, porque a unicidade é por prescrição e a alteração cria outra prescrição.

Refutável por: regra explícita no artefato sobre a vigência da prescrição nova no mesmo dia (ex.: vale só a partir da próxima dose ainda não coberta), mais um critério de aceite que altere quantidade e horário depois da dose dada e exija que ela não volte como pendente.

## #2 (P0)

Alegação: Quando duas cuidadoras deram de fato a mesma dose, o artefato não diz para onde vai a segunda confirmação, e a dose dupla real pode sumir do registro e do estoque.

Refutável por: decisão explícita no artefato sobre o conflito entre ids diferentes na mesma dose, inclusive o vindo da fila pendente, que preserve o segundo relato de forma visível e diga se ele baixa estoque e avisa o responsável, com critério de aceite.

## #3 (P0)

Alegação: Remédio "só se necessário" fica sem aviso de término e sem proteção contra dose repetida, porque os dois mecanismos dependem de horário.

Refutável por: regra explícita no artefato para esse tipo de remédio, com o gatilho do aviso (ex.: saldo mínimo ou consumo médio) e o tratamento de duas doses próximas, mais um critério de aceite para cada um.

## #4 (P0)

Alegação: O "diário do dia", pedido no requisito, não aparece na spec, e a alimentação não tem critério de aceite.

Refutável por: lista fechada dos tipos de registro no artefato, com o diário (ou a decisão explícita do humano de trocá-lo por outra coisa) e critérios de aceite para alimentação e diário.

## #5 (P1)

Alegação: O desencontro de relatos, primeira dor do requisito, continua possível, porque o artefato só avisa antes do segundo registro e não diz como a divergência chega ao responsável.

Refutável por: definição no artefato da chave da refeição e da regra para registros válidos divergentes na linha do tempo e no resumo, com critério de aceite que grave dois relatos opostos.

## #6 (P1)

Alegação: O modelo de estoque não converte embalagem comprada em unidade de dose, então gotas, xarope e injetável não têm saldo nem dias restantes confiáveis.

Refutável por: campo ou regra no artefato que converta embalagem em unidade de dose, com o exemplo do frasco calculado até os dias restantes, ou decisão explícita do humano de que a v1 só controla estoque de remédio contável.

## #7 (P1)

Alegação: O aviso de reposição dispara no cruzamento do prazo, e não no estado abaixo do prazo, então há remédio acabando sem reposição aberta.

Refutável por: regra no artefato que avalie o estado (dias restantes abaixo do prazo e nenhuma reposição não encerrada), que diga quais situações contam como não encerradas, e critérios de aceite para cadastro já baixo e compra insuficiente.

## #8 (P1)

Alegação: A recuperação de senha por link de convite não funciona com o modelo descrito, ou permite tomar a conta de outra pessoa.

Refutável por: artefato com o link de redefinição preso a um usuário específico e distinto do convite de entrada, o caminho de recuperação do responsável, e critério de aceite que tente usar um convite com o telefone de outra conta e receba recusa.

## #9 (P2)

Alegação: Plantão esquecido aberto manda o lembrete de dose para quem já foi embora.

Refutável por: decisão explícita sobre encerramento ou expiração do plantão, ou sobre estender o lembrete a todas quando a dose atrasa.

## #10 (P2)

Alegação: Dose pendente que chega depois da contagem semanal baixa o estoque duas vezes.

Refutável por: regra no artefato que compare a hora do fato com a hora da última contagem antes de movimentar o saldo.

## #11 (P2)

Alegação: Nenhum critério de aceite verifica que o push chega num aparelho, nem na web instalada do iPhone.

Refutável por: critério de aceite com push recebido num Android com o APK e na web instalada, ou decisão explícita de deixar o iPhone sem push até alguém confirmar que há um.
