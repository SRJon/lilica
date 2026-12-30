# Artefato: parar de usar um remédio

## Fatos do sistema atual

- As doses do dia são calculadas de `prescricoes`. Nenhuma dose futura é gravada. Lembrete, atraso, previsão, reposição e aviso de frasco partem das mesmas prescrições.
- `prescricoes.encerrada_em` é o instante em que a prescrição para. No dia desse instante, a prescrição não gera mais dose. Os dias anteriores ficam iguais. A dose já relatada continua na lista.
- Hoje, só a troca com `comecar_agora` grava `encerrada_em`, e a prescrição trocada tem `substituida_por`.
- `prescricoes.fim` é a vigência. `fim_previsto` é o último dia que a pessoa informou.
- Toda transação de dose, estoque ou prescrição trava antes a linha de `remedios`.
- O app guarda dose sem rede e a envia depois com `origem: fila`. O envio na hora leva `origem: na_hora`.
- `conferir_antes` é um 409 que o app instalado conhece. Ele mostra uma pergunta e repete o envio com a confirmação.
- `alteracoes` guarda autor, motivo, valor antigo e valor novo, e recusa UPDATE e DELETE.

## Banco

Migração `00005`, só com colunas novas em `remedios`: `parado_em timestamptz`, `parado_por uuid` com chave para `usuarios`, e `parado_motivo text`. Um CHECK exige as três juntas, ou nenhuma. Todo remédio existente fica com as três nulas.

## Parar

`POST P/remedios/{remedio}/parar`, com `id` e `motivo`. Responsável e cuidadora podem. O motivo é obrigatório, com até 500 caracteres.

Numa transação, com o remédio travado e a hora lida depois da trava:

1. Se o `id` já está em `alteracoes`, para o mesmo autor e remédio, devolve a ficha atual e nada muda. O `id` do envio é o id da linha do histórico.
2. Se o remédio já está parado, devolve a ficha atual e nada muda.
3. Grava as três colunas.
4. Grava `encerrada_em = parado_em` em toda prescrição do remédio que ainda valeria hoje ou depois, inclusive a que começa amanhã. `fim` e `substituida_por` não mudam.
5. Grava o histórico: item `remedio`, com `parado_em` no valor antigo e no novo.
6. Avalia a reposição. Sem consumo, a que está em curso vira `dispensada`.
7. Enfileira o push `remedio_parado` para todos os membros ativos, menos o autor. Este push substitui o aviso comum do histórico.

Efeito em cada item:

| Item | Depois da parada |
|---|---|
| Dose de hoje sem registro, pendente ou atrasada | sai da lista, e ninguém mais é avisado |
| Dose de hoje já relatada | continua na lista |
| Dose de dia anterior sem registro | continua como estava |
| Lembrete já enviado | não volta atrás |
| Reposição em curso | `dispensada` |
| Frasco aberto | continua aberto, sem aviso de vencimento |
| Conflito sem resposta | continua aberto. A resposta e a baixa funcionam como hoje |
| Saldo | não muda. Entrada, contagem e abertura continuam aceitas |

Prescrição nova, alteração e volta de prescrição em remédio parado devolvem 409 `remedio_parado`. A correção de nome e dados continua aceita.

## Voltar a usar

`POST P/remedios/{remedio}/voltar`, com `id`. Responsável e cuidadora podem. O motivo do histórico é fixo: `voltou a ser usado`. A repetição segue a regra do parar. Remédio que não está parado devolve a ficha, sem mudança.

- Até 24 horas depois de `parado_em`: a transação apaga o `encerrada_em` das prescrições em que ele é igual a `parado_em`. A dose volta como era. As doses sem registro desde a parada voltam a aparecer, inclusive as atrasadas.
- Depois de 24 horas: o remédio volta sem dose. A pessoa cadastra dose e horários de novo.

Nos dois casos, as três colunas voltam a nulo, a reposição é avaliada e o push `remedio_parado` sai para todos, menos o autor. A reposição dispensada não reabre: se faltar remédio, nasce outra.

## Dose que chega depois da parada

Prescrição encerrada pela parada é a que tem `encerrada_em` e não tem substituta, ou a que tem `encerrada_em` igual ao `parado_em` do remédio.

- Pela fila: o servidor grava a dose, baixa o estoque e envia o push `conferir_antes` ao responsável e a quem está de plantão. A regra é a mesma da prescrição trocada, até `fim_previsto`. Ela vale também depois que o remédio voltou.
- Na hora, dose `dada` com `ocorrido_em` anterior à parada: grava.
- Na hora, dose `dada` com `ocorrido_em` igual ou posterior: 409 `conferir_antes`, com `detalhe: remedio_parado`. Com a confirmação, grava, baixa e avisa como na fila. Vale também para a dose só se necessário.
- Recusada ou não dada: grava.

O corpo do push `conferir_antes` passa a ser: `Uma dose chegou depois de uma mudança no remédio. Confira no app antes de dar a próxima.`

## Cadastro errado

Não há rota de apagar. O cadastro errado para como os outros, com o motivo `Foi cadastrado errado`.

## Contrato e app instalado

- `GET P/remedios` mantém `itens`, só com os remédios em uso, e ganha `parados`.
- A ficha e a lista ganham `parado`: nulo, ou `em`, `por`, `motivo`, `desfaz_ate` e `prescricoes`, com as que a parada encerrou.
- O app instalado ignora os campos novos. O histórico dele mostra `Outro dado alterado`. O push de tipo desconhecido abre a tela Hoje.
- O app novo trata `parados` e `parado` ausentes como nenhum.

## Telas

- Ficha em uso: "Parar de usar" é uma linha própria, depois de "Dados do remédio". Ela não aparece na primeira tela.
- Tela "Parar de usar": nome do remédio, as doses que deixam de ser cobradas, aviso de dose de hoje já vencida e sem registro com o botão "Registrar antes", saldo que fica guardado e compra em curso que será dispensada. Motivo em quatro opções: "O médico mandou parar", "O tratamento acabou", "Foi cadastrado errado" e "Outro motivo", com texto. O botão final traz o nome do remédio: "Parar Losartana 50 mg". Sem internet, a tela não envia e não guarda na fila.
- Ficha parada: no topo, quem parou, quando e por quê. Até 24 horas, o botão é "Desfazer", com a dose que volta. Depois, é "Voltar a usar", mostra a dose de antes só para leitura e segue para o cadastro de dose e horários.
- Remédios: grupo "Parados" recolhido no fim da lista, com a quantidade.
- Hoje: por 24 horas, uma linha diz qual remédio parou, quem parou e a hora, com link para a ficha.

## Caminho de volta

- A versão anterior da API trabalha com as colunas novas no banco. Ela respeita `encerrada_em`, então o remédio parado não volta a cobrar dose. Ele só reaparece na lista, sem previsão.
- As colunas ficam no banco. Removê-las é um passo manual: `ALTER TABLE remedios DROP COLUMN parado_em, DROP COLUMN parado_por, DROP COLUMN parado_motivo`.
- Se alguém cadastrou dose na versão anterior em remédio parado, a versão nova precisa dele em uso. Antes de subir de novo, um comando limpa as três colunas de remédio com prescrição não encerrada.
