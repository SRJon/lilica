# Rodada 2

Cada objeção original, com a resposta do proponente. O artefato corrigido vem no fim.

## #1 (P0)

Alegação: Alterar a prescrição no meio do dia faz a dose já dada reaparecer como pendente, porque a unicidade é por prescrição e a alteração cria outra prescrição.

Refutável por: regra explícita no artefato sobre a vigência da prescrição nova no mesmo dia (ex.: vale só a partir da próxima dose ainda não coberta), mais um critério de aceite que altere quantidade e horário depois da dose dada e exija que ela não volte como pendente.

Resposta: Corrigido. A prescrição nova vale a partir do dia seguinte. Em “começar agora”, o responsável marca quais horários ainda faltam hoje, e só eles viram pendentes. Seção “Prescrição alterada no meio do dia” e RF-19.

## #2 (P0)

Alegação: Quando duas cuidadoras deram de fato a mesma dose, o artefato não diz para onde vai a segunda confirmação, e a dose dupla real pode sumir do registro e do estoque.

Refutável por: decisão explícita no artefato sobre o conflito entre ids diferentes na mesma dose, inclusive o vindo da fila pendente, que preserve o segundo relato de forma visível e diga se ele baixa estoque e avisa o responsável, com critério de aceite.

Resposta: Corrigido. O segundo relato fica guardado como “dose em conflito”, visível, sem baixa, com push ao responsável e ao plantão. A resolução decide a baixa. Seção “Dose sem duplicidade”, RF-05 e RF-20.

## #3 (P0)

Alegação: Remédio "só se necessário" fica sem aviso de término e sem proteção contra dose repetida, porque os dois mecanismos dependem de horário.

Refutável por: regra explícita no artefato para esse tipo de remédio, com o gatilho do aviso (ex.: saldo mínimo ou consumo médio) e o tratamento de duas doses próximas, mais um critério de aceite para cada um.

Resposta: Corrigido. Aviso por saldo mínimo em doses. Intervalo mínimo e máximo por dia, com confirmação e aviso ao responsável. Seção “Remédio só se necessário”, RF-21 e RF-22.

## #4 (P0)

Alegação: O "diário do dia", pedido no requisito, não aparece na spec, e a alimentação não tem critério de aceite.

Refutável por: lista fechada dos tipos de registro no artefato, com o diário (ou a decisão explícita do humano de trocá-lo por outra coisa) e critérios de aceite para alimentação e diário.

Resposta: Corrigido. Tabela fechada de tipos, com Diário, em “Uma fonte só para o relato”. RF-23 cobre refeição e diário.

## #5 (P1)

Alegação: O desencontro de relatos, primeira dor do requisito, continua possível, porque o artefato só avisa antes do segundo registro e não diz como a divergência chega ao responsável.

Refutável por: definição no artefato da chave da refeição e da regra para registros válidos divergentes na linha do tempo e no resumo, com critério de aceite que grave dois relatos opostos.

Resposta: Corrigido. A chave é dia mais nome da refeição. Relatos opostos ficam válidos, com marca e autores na linha do tempo e no resumo. Seção “Relatos divergentes” e RF-24.

## #6 (P1)

Alegação: O modelo de estoque não converte embalagem comprada em unidade de dose, então gotas, xarope e injetável não têm saldo nem dias restantes confiáveis.

Refutável por: campo ou regra no artefato que converta embalagem em unidade de dose, com o exemplo do frasco calculado até os dias restantes, ou decisão explícita do humano de que a v1 só controla estoque de remédio contável.

Resposta: Corrigido. Campo de rendimento da embalagem, unidade travada após o primeiro movimento e contagem de frasco por fração. Exemplo: 400 gotas, 20 por dia, 20 dias. RF-25.

## #7 (P1)

Alegação: O aviso de reposição dispara no cruzamento do prazo, e não no estado abaixo do prazo, então há remédio acabando sem reposição aberta.

Refutável por: regra no artefato que avalie o estado (dias restantes abaixo do prazo e nenhuma reposição não encerrada), que diga quais situações contam como não encerradas, e critérios de aceite para cadastro já baixo e compra insuficiente.

Resposta: Corrigido. A regra avalia o estado a cada movimento ou alteração, e uma vez por dia. Aberta e receita solicitada contam como em curso. Seção “Reposição com responsável” e RF-09.

## #8 (P1)

Alegação: A recuperação de senha por link de convite não funciona com o modelo descrito, ou permite tomar a conta de outra pessoa.

Refutável por: artefato com o link de redefinição preso a um usuário específico e distinto do convite de entrada, o caminho de recuperação do responsável, e critério de aceite que tente usar um convite com o telefone de outra conta e receba recusa.

Resposta: Corrigido. O link de redefinição tem tipo próprio e usuário de destino. O responsável usa um comando no servidor. Seção “Acesso” e RF-26.

## #9 (P2)

Alegação: Plantão esquecido aberto manda o lembrete de dose para quem já foi embora.

Refutável por: decisão explícita sobre encerramento ou expiração do plantão, ou sobre estender o lembrete a todas quando a dose atrasa.

Resposta: Corrigido. Atraso de 15 minutos avisa todas, e o plantão expira em 24 horas. RF-28.

## #10 (P2)

Alegação: Dose pendente que chega depois da contagem semanal baixa o estoque duas vezes.

Refutável por: regra no artefato que compare a hora do fato com a hora da última contagem antes de movimentar o saldo.

Resposta: Corrigido. O saldo é a última contagem mais os movimentos com hora do fato posterior a ela. RF-27.

## #11 (P2)

Alegação: Nenhum critério de aceite verifica que o push chega num aparelho, nem na web instalada do iPhone.

Refutável por: critério de aceite com push recebido num Android com o APK e na web instalada, ou decisão explícita de deixar o iPhone sem push até alguém confirmar que há um.

Resposta: Corrigido. RF-29 cobre Android com APK e Chrome. O iPhone entra no teste se alguém da família usar um.

## Artefato corrigido

ResumoTrês cuidadoras registram o cuidado num só lugar, com autor e hora. A dose dada baixa o estoque, e o app avisa antes de o remédio acabar. O responsável acompanha de longe, pela web ou pelo APK.

### Problema

Uma pessoa idosa tem três cuidadoras. O familiar responsável mora longe e depende do relato delas. Três falhas se repetem:

- O relato diverge. Uma cuidadora diz que a pessoa não comeu, e outra diz que comeu tudo.
- O remédio acaba sem aviso. A compra ainda depende de uma receita.
- O responsável pergunta todo dia o que foi feito, porque nada fica registrado.
O referencia-mobile cobre parte disso para pets, mas cada pet tem um só dono. A dose não guarda quem a deu e não baixa o estoque. Por isso este é um projeto novo, com peças dos dois apps.

### Escopo

Entra na v1 | Fica para a v2 | Não entra
Linha do tempo com autor e hora | Registro por voz com IA | Cobrança e cadastro público
Remédios, prescrições e doses | WhatsApp pela Evolution API | Diagnóstico ou sugestão de dose
Estoque com previsão de término | E-mail | Internação, cirurgia e gastos
Plantão e passagem de turno | Foto de receita e de refeição | Uso completo sem internet
Push, web e APK | PDF para o médico | Publicação em loja

### Solução

#### Uma fonte só para o relato

Todo cuidado vira um registro com autor, hora do fato e hora da gravação. O toque resolve o comum, e todo tipo aceita texto livre. A lista de tipos é fechada:

Tipo | O que guarda
Dose | dada, recusada ou não dada, com motivo
Refeição | café, lanche da manhã, almoço, lanche da tarde, jantar ou ceia. Comeu tudo, metade, pouco ou nada
Diário | como ela passou: bem, normal ou mal. Texto livre sobre o dia
Líquido | quantidade em ml
Sinal vital | pressão, glicemia, temperatura, saturação ou peso
Higiene, evacuação e sono | opção e observação
Ocorrência | queda, vômito, dor, febre ou outra. Pode ser importante
Um registro nunca muda. A correção anula o anterior e cria outro, e os dois seguem visíveis.

#### Relatos divergentes

Dia e nome da refeição identificam a mesma refeição. Se já existe relato, a tela mostra o anterior antes de gravar o segundo.

Dois relatos opostos ficam os dois válidos, com a marca “relatos divergentes”. A linha do tempo e o resumo mostram ambos, com os autores. A marca sai quando alguém anula um deles. O app nunca escolhe um lado.

#### Dose sem duplicidade

A prescrição define os horários. O servidor calcula as doses do dia, sem gravar dose futura. Uma dose aceita um só registro válido, e o banco garante essa regra.

Se a segunda cuidadora confirma a mesma dose, ela vê: “Já registrada por Ana às 8h05”. O aviso reduz o risco de dose dupla, mas depende de internet.

Um envio atrasado pode trazer outra confirmação da mesma dose. O servidor guarda esse relato como “dose em conflito”, sem baixar o estoque. A tela destaca o conflito, e o responsável e o plantão recebem push na hora.

Quem resolve escolhe entre duas respostas. “Foi a mesma dose” anula o segundo relato. “Foi dose a mais” baixa o estoque e cria uma ocorrência importante.

#### Prescrição alterada no meio do dia

A prescrição nova vale a partir do dia seguinte. O dia atual termina na prescrição antiga.

Para valer hoje, o responsável escolhe “começar agora”. A tela mostra as doses já dadas hoje e pede quais horários ainda faltam. Só os horários marcados viram dose pendente.

#### Remédio só se necessário

Esse remédio não tem horário. A prescrição guarda o intervalo mínimo e o máximo por dia, copiados da receita. Dose fora desses limites mostra a última dose, com hora e autor, e pede confirmação. A confirmação avisa o responsável.

O aviso de compra usa saldo mínimo, em doses, no lugar de dias restantes.

#### Estoque que se paga sozinho

A dose dada baixa o estoque na mesma transação. Dose recusada não baixa. O saldo é a última contagem mais os movimentos com hora do fato posterior a ela. Por isso, um envio atrasado não desconta duas vezes.

O estoque usa a unidade da dose: comprimido, gota, ml ou UI. O cadastro guarda quantas unidades cada embalagem rende. Um frasco de 20 ml, com 20 gotas por ml, rende 400 gotas. Com 10 gotas duas vezes ao dia, ele dura 20 dias. O responsável copia da bula o valor de gotas por ml.

Na contagem de frasco aberto, a cuidadora escolhe: cheio, três quartos, metade, um quarto ou vazio. A unidade trava depois do primeiro movimento.

O app calcula os dias restantes pelas prescrições ativas. O aviso sai com 20 dias quando o remédio exige receita, e com 10 dias nos demais. Os dois prazos são configuráveis por remédio.

A contagem semanal corrige a diferença entre o app e a caixa. O ajuste fica registrado com autor.

#### Reposição com responsável

O servidor compara os dias restantes com o prazo depois de cada movimento ou alteração, e também uma vez por dia. Abaixo do prazo, sem reposição em curso, ele abre uma.

Aberta e receita solicitada contam como em curso. A compra dá entrada no estoque e encerra a reposição. Se a compra foi pequena e o saldo segue abaixo do prazo, outra reposição abre. Quem assume aparece para todos.

#### Plantão

A cuidadora toca em “Assumir plantão”. O plantão anterior termina, e a tela mostra o resumo do turno que passou. O lembrete vai para quem está de plantão. Sem plantão aberto, ele vai para todas.

Dose com 15 minutos de atraso avisa todas, mesmo com plantão aberto. O plantão termina sozinho depois de 24 horas.

#### Avisos ao responsável

- Dose sem registro 30 minutos depois do horário.
- Reposição aberta ou parada há três dias.
- Ocorrência marcada como importante, como queda ou vômito.
- Resumo do dia às 20h, montado por regra fixa, sem IA.
Limite honestoO app mostra quem registrou e quando. Ele não prova que o fato aconteceu. Ele também não substitui uma chamada de emergência.

### Componentes

#### Stack

Peça | Escolha
Backend | Go, pgx, sqlc
Banco | PostgreSQL 17
Web e APK | Expo, React Native Web, TypeScript
Push | Firebase Cloud Messaging
Agendador | Rotina dentro da API

#### Tabelas

Tabela | Guarda | Regra no banco
usuarios | nome, telefone, hash da senha | telefone único
sessoes | hash do token, validade, aparelho | revogável
pacientes | nome, nascimento, alergias, fuso, hora do resumo | 
membros | usuário, paciente, papel, situação | um vínculo por par
convites | hash do código, tipo, papel, usuário de destino, validade | uso único, 48 horas. Redefinição exige usuário de destino
remedios | nome, unidade, rendimento da embalagem, exige receita, prazo de aviso, saldo mínimo | pertence a um paciente
prescricoes | quantidade, horários, dias, início, fim, intervalo mínimo, máximo por dia | alterar encerra a atual e cria outra
registros | tipo, autor, hora do fato, dados, anulação | uma dose válida por prescrição e horário. A dose em conflito fica fora da regra
movimentos_estoque | remédio, quantidade, motivo, registro, hora do fato | só inserção
reposicoes | remédio, situação, responsável | uma em curso por remédio
plantoes | cuidadora, início, fim | um aberto por paciente
dispositivos | token de push, usuário | token único
notificacoes | destinatário, canal, chave, tentativas | chave única evita aviso repetido

#### Acesso

Ação | Responsável | Cuidadora
Ver a linha do tempo e o estoque | sim | sim
Registrar cuidado e dose | sim | sim
Dar entrada e contar estoque | sim | sim
Anular registro | qualquer um | só o próprio
Alterar remédio e prescrição | sim | não
Convidar e remover pessoa | sim | não
O login usa telefone e senha. O responsável gera um link de convite e envia como preferir. A primeira conta nasce por um comando no servidor. 

Se uma cuidadora esquece a senha, o responsável gera um link de redefinição. Esse link pertence àquela pessoa e só troca a senha dela. O convite de entrada só cria conta nova, e recusa telefone já cadastrado. A senha do responsável se redefine por um comando no servidor.

#### O que vem dos outros apps

Origem | Peça | Uso
referencia-estoque | medicamentos_cmed.json, 28.033 itens | Busca de nome no cadastro do remédio
referencia-estoque | Layout do backend e workflow de deploy | Base do serviço
referencia-mobile | build-android.yml | Geração do APK
referencia-mobile | NotificationProvider.tsx | Base do push no app
referencia-mensagens | EvolutionWhatsAppService.cs | Referência do canal WhatsApp na v2

### Riscos

Risco | Resposta
Cuidadora não adota o app | Registro comum em até três toques. Teste com uma cuidadora antes das outras
Internet falha na hora do registro | O app guarda o envio pendente e repete com o mesmo id, sem duplicar. A tela mostra “não enviado”
Push não chega | A tela Hoje mostra dose atrasada mesmo sem push
iPhone não instala APK | A web funciona na tela inicial. O push no iPhone exige essa instalação e iOS 16.4 ou superior
Dado de saúde vaza | Acesso conferido por paciente em toda rota. Push sem nome de remédio nem da pessoa. Log sem conteúdo de registro
Dado de saúde fora do Brasil | O servidor fica na Alemanha. A família aceita um termo no primeiro acesso, e o responsável exporta ou apaga os dados
Servidor perde o disco | Backup diário cifrado, com cópia fora do servidor e restauração testada
Servidor compartilhado tem pouca memória | Limite de memória por container. Medir o uso atual antes do deploy
Evolution API por QR code, na v2 | Usa conexão não oficial, e o WhatsApp pode bloquear o número. Usar um número separado

### Contrato de tela

Tela | Papel e tarefa | Ação principal | Sem rolar | Estados
Entrar | todos: acessar | Entrar | telefone e senha | erro, convite vencido
Hoje | cuidadora: registrar o turno | Registrar | plantão, próxima dose, doses atrasadas | sem dose, atraso, conflito, não enviado
Registrar | cuidadora: anotar um cuidado | Salvar | tipos de cuidado | registro parecido já existe
Linha do tempo | responsável: saber como foi o dia | Filtrar por dia | resumo do dia e últimos registros | vazio, registro anulado, relatos divergentes, muitos itens
Remédios | todos: ver o que vai acabar | Dar entrada | menor prazo primeiro, com dias restantes | sem remédio, sem estoque
Ficha do remédio | responsável: manter a prescrição | Salvar | saldo, dias restantes, horários | só se necessário, começar agora
Reposição | todos: comprar a tempo | Assumir | situação e responsável | nenhuma aberta
Equipe | responsável: controlar acesso | Convidar | pessoas e papéis | convite pendente
No celular, a navegação fica embaixo. No computador, ela fica na lateral, e a linha do tempo divide a tela com o resumo. Alvo de toque tem 48 px no mínimo. Texto base tem 18 px. O tema acompanha o do sistema.

### Fontes

nenhuma. O humano confirmou que não existe documentação fora do código.

### Critérios de aceite

Id | Critério
RF-01 | Três cuidadoras e o responsável acessam o mesmo paciente, cada um com seu login.
RF-02 | Usuário sem vínculo ativo recebe 404 em toda rota daquele paciente.
RF-03 | Todo registro mostra autor, hora do fato e hora da gravação.
RF-04 | Anular um registro mantém o original visível e exige motivo.
RF-05 | Duas confirmações da mesma dose, com ids diferentes, geram um registro válido, uma baixa e um conflito visível, com push.
RF-06 | Dose dada baixa o estoque. Dose recusada não baixa. Dose anulada devolve a quantidade.
RF-07 | O mesmo envio repetido com o mesmo id não duplica registro.
RF-08 | A tela mostra dias restantes calculados pelas prescrições ativas.
RF-09 | Remédio abaixo do prazo e sem reposição em curso ganha uma só, com um aviso por pessoa. Vale para cadastro já baixo e compra insuficiente.
RF-10 | Dose sem registro 30 minutos depois do horário avisa o responsável uma vez.
RF-11 | O lembrete de dose vai para quem está de plantão, ou para todas sem plantão aberto.
RF-12 | O texto do push não traz nome de remédio nem da pessoa cuidada.
RF-13 | Remover uma cuidadora encerra as sessões dela e preserva os registros.
RF-14 | O responsável exporta e apaga os dados do paciente.
RF-15 | Um comando do Compose sobe web, API e banco, e as migrações executam sozinhas.
RF-16 | O workflow gera um APK assinado que acessa a API de produção.
RF-17 | O backup restaurado num banco vazio traz os mesmos totais por tabela.
RF-18 | A web funciona em 360 px de largura, sem rolagem horizontal.
RF-19 | Dose dada às 8h não volta como pendente quando o responsável altera a quantidade ou o horário às 8h30.
RF-20 | Resolver o conflito como dose a mais baixa o estoque e cria ocorrência importante. Resolver como a mesma dose não baixa.
RF-21 | Remédio só se necessário abre reposição quando o saldo chega ao mínimo.
RF-22 | Dose só se necessário fora do intervalo ou do máximo exige confirmação e avisa o responsável.
RF-23 | A cuidadora registra refeição e diário, e os dois aparecem na linha do tempo e no resumo.
RF-24 | Dois relatos opostos do mesmo almoço aparecem com autores e marca de divergência, na linha do tempo e no resumo.
RF-25 | Frasco de 400 gotas, com 20 gotas por dia, mostra 20 dias restantes.
RF-26 | Convite usado com telefone de outra conta é recusado, e a senha daquela conta fica igual.
RF-27 | Dose com hora anterior à última contagem não altera o saldo.
RF-28 | Dose com 15 minutos de atraso avisa todas as cuidadoras.
RF-29 | O push chega num Android com o APK e num Chrome com a web. O teste no iPhone entra se alguém da família usar um.
