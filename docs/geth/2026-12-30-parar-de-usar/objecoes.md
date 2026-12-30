# Rodada 1: objeções do geth

Li só o requisito e o artefato, sem abrir código. As objeções 2, 3 e 9 dependem de comportamento atual que o artefato não descreve. Se o código já cobre o caso, elas caem com um teste ou trecho.

Placar: 3 P0, 6 P1, 1 P2.

```
OBJEÇÃO #1
Severidade: P0
Alegação: Depois de 24 horas, "Voltar a usar" e cadastrar a dose são dois passos separados, e parar entre eles deixa o remédio em uso sem cobrar dose nenhuma.
Evidência: "Depois de 24 horas: o remédio volta sem dose. A pessoa cadastra dose e horários de novo." e "Prescrição nova [...] em remédio parado devolvem 409". O 409 obriga o voltar a vir antes da prescrição. O push sai já no voltar.
Cenário:
  1. O remédio foi parado há 3 dias. O médico manda voltar.
  2. O responsável toca em "Voltar a usar". O servidor limpa as três colunas e avisa todos.
  3. O telefone toca, ou a rede cai, antes de ele salvar dose e horários.
  4. O remédio aparece entre os em uso. O motivo da parada sumiu da ficha.
  5. Não há prescrição ativa, então não há dose na lista, lembrete nem atraso.
  6. A equipe acha que o remédio voltou, e ninguém dá a dose.
Refutável por: uma destas três: (a) o artefato passa a gravar volta e prescrição nova na mesma transação; (b) o artefato mantém o remédio como parado até a prescrição existir; (c) trecho de código ou do artefato que mostre aviso visível, na tela Hoje, para remédio em uso sem prescrição ativa.
```

```
OBJEÇÃO #2
Severidade: P0
Alegação: A dose sem registro do dia anterior continua cobrada depois da parada, então uma parada logo após a meia-noite deixa o app pedindo um remédio suspenso.
Evidência: "Dose de dia anterior sem registro | continua como estava" e "No dia desse instante, a prescrição não gera mais dose. Os dias anteriores ficam iguais."
Cenário:
  1. A dose das 23h não foi registrada e está atrasada.
  2. À 0h10 o médico manda parar, e a cuidadora para o remédio.
  3. A parada tira só as doses do dia novo. A das 23h é do dia anterior e continua atrasada.
  4. Quem está de plantão vê a dose atrasada, ou recebe o aviso de atraso, e dá o remédio suspenso.
  5. O 409 `conferir_antes` só aparece no registro, quando a dose pode já ter sido dada.
Refutável por: teste ou código atual que mostre que, depois da meia-noite, a dose do dia anterior não gera aviso de atraso nem aparece como dose a dar; ou regra no artefato que tire a cobrança de toda dose sem registro de remédio parado, de qualquer dia.
```

```
OBJEÇÃO #3
Severidade: P0
Alegação: O caminho de volta não diz o que a versão anterior da API faz com a dose da fila de uma prescrição encerrada sem substituta, estado que ela nunca viu, e a dose pode ser recusada e sumir.
Evidência: "Hoje, só a troca com `comecar_agora` grava `encerrada_em`, e a prescrição trocada tem `substituida_por`." A parada cria `encerrada_em` com `substituida_por` nula. O "Caminho de volta" só afirma que a versão anterior não cobra a dose.
Cenário:
  1. A cuidadora dá a dose das 8h sem internet, e ela fica na fila.
  2. O responsável para o remédio às 9h, na versão nova.
  3. Às 10h a API volta para a versão anterior.
  4. Às 11h o celular envia a dose com `origem: fila`.
  5. Se a versão anterior só aceita prescrição encerrada com substituta, ela recusa o envio.
  6. O registro se perde e o estoque não baixa, o que o item 3 do requisito proíbe.
Refutável por: teste na versão atual da API, com `encerrada_em` preenchido, `substituida_por` nula e `origem: fila`, que grave a dose e baixe o estoque; ou trecho de código que mostre que a aceitação não depende de `substituida_por`.
```

```
OBJEÇÃO #4
Severidade: P1
Alegação: "Desfazer" e "Voltar a usar" são a mesma rota, e o servidor escolhe o efeito pelo relógio, então a tela pode prometer a dose de volta e o servidor devolver o remédio sem dose.
Evidência: `POST P/remedios/{remedio}/voltar`, só "com `id`". "Até 24 horas, o botão é 'Desfazer', com a dose que volta."
Cenário:
  1. O remédio foi parado ontem às 14h. A ficha é aberta hoje às 13h58 e mostra "Desfazer".
  2. A pessoa confere com a família e toca no botão às 14h01.
  3. O servidor aplica a regra de depois de 24 horas: remédio em uso, prescrições ainda encerradas.
  4. O pedido dá certo, sem erro. A pessoa acredita que desfez.
  5. As doses não voltam, e o remédio cai no estado da objeção 1.
Refutável por: o artefato passa a enviar a intenção (desfazer ou voltar) e a recusar o desfazer vencido com erro nomeado; ou regra escrita no artefato que obrigue a tela a tratar a resposta sem dose e levar ao cadastro.
```

```
OBJEÇÃO #5
Severidade: P1
Alegação: Desfazer traz de volta, todas de uma vez e como atrasadas, as doses do período parado, sem dizer que o remédio estava parado naquele horário, e isso convida à dose em dobro.
Evidência: "As doses sem registro desde a parada voltam a aparecer, inclusive as atrasadas."
Cenário:
  1. O remédio de 8h, 14h e 20h é parado por engano às 7h50.
  2. O responsável desfaz às 19h45.
  3. As doses de 8h e 14h voltam como atrasadas, e a das 20h vence em 15 minutos.
  4. A cuidadora que entrou às 19h vê três doses pendentes, sem explicação.
  5. Ela dá mais de uma para limpar a lista.
Refutável por: regra no artefato que marque as doses entre a parada e a volta como "remédio estava parado" e não as cobre; ou código ou teste atual que mostre que o app já avisa sobre dose próxima do mesmo remédio antes de a cuidadora dar uma atrasada.
```

```
OBJEÇÃO #6
Severidade: P1
Alegação: Nada impede cadastrar de novo um remédio que está parado, e a volta do original deixa dois cadastros ativos cobrando a mesma dose.
Evidência: `GET P/remedios` mantém em `itens` "só [...] os remédios em uso". "O app instalado ignora os campos novos." O voltar não verifica duplicata.
Cenário:
  1. A cuidadora A para a Losartana por engano.
  2. A cuidadora B usa o app antigo. O remédio some da lista dela, sem grupo "Parados".
  3. B acha que falta o cadastro e cria a Losartana com os mesmos horários.
  4. A percebe o engano e toca em "Desfazer".
  5. A tela Hoje mostra duas doses de Losartana às 20h, e as duas são dadas.
Refutável por: restrição ou validação existente que recuse, ou avise sobre, remédio de mesmo nome no cadastro e que considere os parados; ou regra no artefato que faça essa checagem no cadastro ou no voltar.
```

```
OBJEÇÃO #7
Severidade: P1
Alegação: Parar e voltar usam o mesmo push `remedio_parado`, sem texto definido, então a volta pode ser lida como parada.
Evidência: "Enfileira o push `remedio_parado`" no parar, e "o push `remedio_parado` sai para todos, menos o autor" no voltar. O corpo do push `conferir_antes` está escrito. O deste, não.
Cenário:
  1. O remédio é parado às 9h, e todos recebem o push.
  2. Às 11h alguém desfaz, e todos recebem um push do mesmo tipo.
  3. A cuidadora lê o segundo como repetição do primeiro.
  4. No app antigo o push abre a tela Hoje, sem linha de explicação, e o histórico mostra "Outro dado alterado".
  5. Ela segue achando que o remédio está parado e não dá a dose das 14h.
Refutável por: o artefato declara o corpo do push nos dois casos, com textos que distingam parada de volta e sem nome de remédio ou pessoa; ou declara um texto único que não afirme parada e mande conferir no app.
```

```
OBJEÇÃO #8
Severidade: P1
Alegação: A dose dada antes da parada e esquecida sem registro não tem tela para ser registrada depois, embora o servidor a aceite.
Evidência: "Dose de hoje sem registro, pendente ou atrasada | sai da lista" contra "Na hora, dose `dada` com `ocorrido_em` anterior à parada: grava". A seção "Telas" só oferece "Registrar antes", e antes de parar.
Cenário:
  1. A cuidadora dá a dose das 8h e esquece de registrar.
  2. Às 10h o responsável para o remédio. Ele vê o aviso de dose vencida, não sabe se foi dada e segue.
  3. A dose das 8h sai da lista.
  4. A cuidadora lembra às 11h e não acha onde registrar.
  5. O histórico fica sem a dose, o saldo fica errado, e uma dose esquecida de verdade também não deixa rastro.
Refutável por: tela existente ou descrita no artefato que permita registrar, com o remédio parado, a dose de hoje com horário anterior à parada; ou regra que mantenha na lista, sem cobrança, a dose vencida antes da parada.
```

```
OBJEÇÃO #9
Severidade: P1
Alegação: O artefato conta com a pergunta do `conferir_antes` no app instalado, mas não diz que texto ela mostra quando o motivo é remédio parado.
Evidência: "`conferir_antes` é um 409 que o app instalado conhece. Ele mostra uma pergunta e repete o envio com a confirmação." O `detalhe: remedio_parado` é valor novo, que esse app não conhece.
Cenário:
  1. O app antigo está com a lista Hoje de antes da parada.
  2. A cuidadora marca a dose das 14h como dada. O remédio parou às 10h.
  3. O servidor responde 409 com `detalhe: remedio_parado`.
  4. O app mostra o texto que já tem, talvez sobre troca de dose ou dose repetida, ou falha no detalhe desconhecido.
  5. Ela confirma sem saber que o remédio parou e repete o erro na próxima dose.
Refutável por: código do app instalado que mostre, para `detalhe` desconhecido, a mensagem vinda do servidor ou um texto genérico verdadeiro para remédio parado, sem quebrar o reenvio.
```

```
OBJEÇÃO #10
Severidade: P2
Alegação: O caminho de volta cita um comando para subir a versão nova de novo, mas não o escreve.
Evidência: "Antes de subir de novo, um comando limpa as três colunas de remédio com prescrição não encerrada." O requisito pede "o caminho de volta escrito". O `DROP COLUMN` está escrito, e este não.
Cenário:
  1. A API volta para a versão anterior, e alguém cadastra dose num remédio parado.
  2. Quem sobe a versão nova esquece o passo ou improvisa o SQL.
  3. O remédio fica parado e com prescrição ativa ao mesmo tempo: cobra dose na tela Hoje e aparece em "Parados".
Refutável por: o SQL escrito no artefato, com a condição exata de prescrição não encerrada.
```

## O que resistiu

- **Repetição do envio:** o `id` gravado em `alteracoes` cobre o reenvio do parar mesmo depois de um voltar.
- **Duas paradas ao mesmo tempo:** a trava em `remedios` e a hora lida depois dela resolvem a corrida.
- **Desfazer seletivo:** comparar `encerrada_em` com `parado_em` não reabre prescrição encerrada antes, por troca.
- **Dose da fila com a versão nova no ar:** grava, baixa o estoque e avisa. O item 3 do requisito está atendido nesse caminho.
- **Cadastro errado:** não apagar é decisão explícita e coerente com a regra de só inserir.
