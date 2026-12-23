# Artefato: spec do app, v1

ResumoTrês cuidadoras registram o cuidado num só lugar, com autor e hora. A dose dada baixa o estoque, e o app avisa antes de o remédio acabar. O responsável acompanha de longe, pela web ou pelo APK.

## Problema

Uma pessoa idosa tem três cuidadoras. O familiar responsável mora longe e depende do relato delas. Três falhas se repetem:

- O relato diverge. Uma cuidadora diz que a pessoa não comeu, e outra diz que comeu tudo.
- O remédio acaba sem aviso. A compra ainda depende de uma receita.
- O responsável pergunta todo dia o que foi feito, porque nada fica registrado.

O referencia-mobile cobre parte disso para pets, mas cada pet tem um só dono. A dose não guarda quem a deu e não baixa o estoque. Por isso este é um projeto novo, com peças dos dois apps.

## Escopo

Entra na v1 | Fica para a v2 | Não entra
Linha do tempo com autor e hora | Registro por voz com IA | Cobrança e cadastro público
Remédios, prescrições e doses | WhatsApp pela Evolution API | Diagnóstico ou sugestão de dose
Estoque com previsão de término | E-mail | Internação, cirurgia e gastos
Plantão e passagem de turno | Foto de receita e de refeição | Uso completo sem internet
Push, web e APK | PDF para o médico | Publicação em loja

## Solução

### Uma fonte só para o relato

Todo cuidado vira um registro com autor, hora do fato e hora da gravação. A cuidadora toca numa opção em vez de escrever. Refeição, por exemplo, aceita: tudo, metade, pouco, nada.

Um registro nunca muda. A correção anula o anterior e cria outro, e os dois seguem visíveis. Se duas pessoas registram a mesma refeição, a tela mostra o registro existente antes de gravar o segundo.

### Dose sem duplicidade

A prescrição define os horários. O servidor calcula as doses do dia, sem gravar dose futura. Uma dose aceita um só registro válido, e o banco garante essa regra.

Se a segunda cuidadora confirma a mesma dose, ela vê: “Já registrada por Ana às 8h05”. Esse aviso evita dar o remédio duas vezes.

### Estoque que se paga sozinho

A dose dada baixa o estoque na mesma transação. Dose recusada não baixa. O saldo é a soma dos movimentos, nunca um número escrito por cima.

O app calcula os dias restantes pelas prescrições ativas. O aviso sai com 20 dias quando o remédio exige receita, e com 10 dias nos demais. Os dois prazos são configuráveis por remédio.

A contagem semanal corrige a diferença entre o app e a caixa. O ajuste fica registrado com autor.

### Reposição com responsável

O aviso abre uma reposição com três situações: aberta, receita solicitada e comprada. Quem assume aparece para todos. A compra dá entrada no estoque.

### Plantão

A cuidadora toca em “Assumir plantão”. O plantão anterior termina, e a tela mostra o resumo do turno que passou. O lembrete vai para quem está de plantão. Sem plantão aberto, ele vai para todas.

### Avisos ao responsável

- Dose sem registro 30 minutos depois do horário.
- Reposição aberta ou parada há três dias.
- Ocorrência marcada como importante, como queda ou vômito.
- Resumo do dia às 20h, montado por regra fixa, sem IA.

Limite honestoO app mostra quem registrou e quando. Ele não prova que o fato aconteceu. Ele também não substitui uma chamada de emergência.

## Componentes

### Stack

Peça | Escolha
Backend | Go, pgx, sqlc
Banco | PostgreSQL 17
Web e APK | Expo, React Native Web, TypeScript
Push | Firebase Cloud Messaging
Agendador | Rotina dentro da API

### Tabelas

Tabela | Guarda | Regra no banco
usuarios | nome, telefone, hash da senha | telefone único
sessoes | hash do token, validade, aparelho | revogável
pacientes | nome, nascimento, alergias, fuso, hora do resumo | 
membros | usuário, paciente, papel, situação | um vínculo por par
convites | hash do código, papel, validade | uso único, 48 horas
remedios | nome, unidade, exige receita, prazo de aviso | pertence a um paciente
prescricoes | quantidade, horários, dias, início, fim | alterar encerra a atual e cria outra
registros | tipo, autor, hora do fato, dados, anulação | uma dose válida por prescrição e horário
movimentos_estoque | remédio, quantidade, motivo, registro | só inserção
reposicoes | remédio, situação, responsável | uma aberta por remédio
plantoes | cuidadora, início, fim | um aberto por paciente
dispositivos | token de push, usuário | token único
notificacoes | destinatário, canal, chave, tentativas | chave única evita aviso repetido

### Acesso

Ação | Responsável | Cuidadora
Ver a linha do tempo e o estoque | sim | sim
Registrar cuidado e dose | sim | sim
Dar entrada e contar estoque | sim | sim
Anular registro | qualquer um | só o próprio
Alterar remédio e prescrição | sim | não
Convidar e remover pessoa | sim | não
O login usa telefone e senha. O responsável gera um link de convite e envia como preferir. A primeira conta nasce por um comando no servidor. Se uma cuidadora esquece a senha, o responsável gera outro link.

### O que vem dos outros apps

Origem | Peça | Uso
referencia-estoque | medicamentos_cmed.json, 28.033 itens | Busca de nome no cadastro do remédio
referencia-estoque | Layout do backend e workflow de deploy | Base do serviço
referencia-mobile | build-android.yml | Geração do APK
referencia-mobile | NotificationProvider.tsx | Base do push no app
referencia-mensagens | EvolutionWhatsAppService.cs | Referência do canal WhatsApp na v2

## Riscos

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

## Contrato de tela

Tela | Papel e tarefa | Ação principal | Sem rolar | Estados
Entrar | todos: acessar | Entrar | telefone e senha | erro, convite vencido
Hoje | cuidadora: registrar o turno | Registrar | plantão, próxima dose, doses atrasadas | sem dose, atraso, não enviado
Registrar | cuidadora: anotar um cuidado | Salvar | tipos de cuidado | registro parecido já existe
Linha do tempo | responsável: saber como foi o dia | Filtrar por dia | resumo do dia e últimos registros | vazio, registro anulado, muitos itens
Remédios | todos: ver o que vai acabar | Dar entrada | menor prazo primeiro, com dias restantes | sem remédio, sem estoque
Ficha do remédio | responsável: manter a prescrição | Salvar | saldo, dias restantes, horários | uso só se necessário
Reposição | todos: comprar a tempo | Assumir | situação e responsável | nenhuma aberta
Equipe | responsável: controlar acesso | Convidar | pessoas e papéis | convite pendente
No celular, a navegação fica embaixo. No computador, ela fica na lateral, e a linha do tempo divide a tela com o resumo. Alvo de toque tem 48 px no mínimo. Texto base tem 18 px. O tema acompanha o do sistema.

## Fontes

nenhuma. O humano confirmou que não existe documentação fora do código.

## Critérios de aceite

Id | Critério
RF-01 | Três cuidadoras e o responsável acessam o mesmo paciente, cada um com seu login.
RF-02 | Usuário sem vínculo ativo recebe 404 em toda rota daquele paciente.
RF-03 | Todo registro mostra autor, hora do fato e hora da gravação.
RF-04 | Anular um registro mantém o original visível e exige motivo.
RF-05 | Duas confirmações simultâneas da mesma dose geram um registro e uma baixa.
RF-06 | Dose dada baixa o estoque. Dose recusada não baixa. Dose anulada devolve a quantidade.
RF-07 | O mesmo envio repetido com o mesmo id não duplica registro.
RF-08 | A tela mostra dias restantes calculados pelas prescrições ativas.
RF-09 | O saldo que cruza o prazo de aviso abre uma só reposição e envia um só aviso por pessoa.
RF-10 | Dose sem registro 30 minutos depois do horário avisa o responsável uma vez.
RF-11 | O lembrete de dose vai para quem está de plantão, ou para todas sem plantão aberto.
RF-12 | O texto do push não traz nome de remédio nem da pessoa cuidada.
RF-13 | Remover uma cuidadora encerra as sessões dela e preserva os registros.
RF-14 | O responsável exporta e apaga os dados do paciente.
RF-15 | Um comando do Compose sobe web, API e banco, e as migrações executam sozinhas.
RF-16 | O workflow gera um APK assinado que acessa a API de produção.
RF-17 | O backup restaurado num banco vazio traz os mesmos totais por tabela.
RF-18 | A web funciona em 360 px de largura, sem rolagem horizontal.
