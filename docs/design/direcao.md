# Direção visual do Lilica

O nome completo é “Lilica - cuidado com idoso”. A marca exibida no app é “Lilica”. O nome completo aparece só na tela Entrar e no convite, com a segunda parte embaixo da marca.

| Arquivo | Telas |
|---|---|
| `prototipo.html` | Hoje, Registrar, Linha do tempo, Remédios |
| `acesso.html` | Entrar, aceitar convite, nova senha |
| `remedio.html` | ficha, frasco aberto, histórico de alterações |
| `prescricao.html` | alterar prescrição |
| `injetavel.html` | dose injetável de quantidade variável |
| `conflito.html` | dose em conflito, `conferir antes de dar` |
| `reposicao-equipe.html` | Reposição e Equipe |
| `base.css`, `base.js` | tokens, fonte, ícones e componentes de todas as páginas |

Abra as páginas pelo navegador, com a pasta inteira. O seletor no topo troca o caso mostrado. Os dados são fictícios.

A fonte das regras de negócio é `docs/specs/2026-12-22-lilica-v1.html`.

## Ideia

O visual nasce de dois objetos que uma casa com cuidadoras já usa.

- **Caderno de cuidado.** A caneta azul marca ação e registro feito. O marca-texto marca o que alguém precisa verificar. A caneta vermelha marca atraso e erro. O registro anulado aparece riscado, como no papel.
- **Porta-comprimidos.** A tela Hoje abre com três compartimentos: manhã, tarde e noite. Cada cápsula é uma dose. Este é o único elemento de destaque do app.

Cada cor tem um só significado, e nenhuma cor aparece sem texto ou forma. Não há verde de sucesso.

## Paleta

| Token | Claro | Escuro | Uso |
|---|---|---|---|
| `fundo` | `#F1F5FB` | `#0F1628` | página |
| `superficie` | `#FFFFFF` | `#182138` | campo, bloco, navegação |
| `elevada` | `#FFFFFF` | `#222D49` | folha e lista aberta |
| `linha` | `#D3DCEA` | `#324062` | divisória decorativa |
| `contorno` | `#6B7890` | `#8391B0` | borda de controle |
| `texto` | `#16203A` | `#EAF0FB` | texto principal |
| `texto-2` | `#4A5670` | `#AEBAD2` | rótulo e apoio |
| `caneta` | `#1E46B4` | `#9DB8FF` | ação, seleção, dose dada |
| `sobre-caneta` | `#FFFFFF` | `#0F1628` | texto sobre `caneta` |
| `caneta-fraca` | `#DFE8FC` | `#24355F` | item ativo, período atual |
| `marca` | `#FFE45C` | `#463D08` | verificar: conflito, divergência, prazo baixo, não enviado |
| `sobre-marca` | `#16203A` | `#FFE873` | texto sobre `marca` |
| `vermelha` | `#A81C28` | `#FFA6AA` | atraso e erro de campo |
| `vermelha-fraca` | `#FCE4E6` | `#4A1D25` | fundo do aviso de atraso |

O tema segue o do sistema. Uma chave visível força claro ou escuro.

### Contraste medido

Medição com `contraste.py`, da skill `sem-plastico`. Texto exige 4,5:1, e borda de controle exige 3:1.

| Par | Claro | Escuro |
|---|---|---|
| `texto` sobre `fundo` | 14,74 | 15,75 |
| `texto` sobre `superficie` | 16,13 | 13,97 |
| `texto` sobre `caneta-fraca` | 13,12 | 10,49 |
| `texto-2` sobre `fundo` | 6,72 | 9,23 |
| `texto-2` sobre `superficie` | 7,35 | 8,19 |
| `texto-2` sobre `elevada` | 7,35 | 6,98 |
| `caneta` sobre `fundo` | 7,41 | 9,21 |
| `caneta` sobre `superficie` | 8,11 | 8,17 |
| `caneta` sobre `caneta-fraca` | 6,60 | 6,14 |
| `sobre-caneta` sobre `caneta` | 8,11 | 9,21 |
| `sobre-marca` sobre `marca` | 12,68 | 8,82 |
| `vermelha` sobre `vermelha-fraca` | 6,07 | 7,56 |
| `vermelha` sobre `fundo` | 6,71 | 9,68 |
| `contorno` sobre `fundo` | 4,07 | 5,70 |
| `contorno` sobre `superficie` | 4,45 | 5,06 |
| `contorno` sobre `elevada` | 4,45 | 4,31 |

`contorno` nunca vira cor de texto. O controle desabilitado usa `contorno` com opacidade, e fica fora da exigência.

## Tipografia

A família é Reddit Sans, com licença OFL. No app, use o pacote `@expo-google-fonts/reddit-sans`, versão 0.4.2, com os pesos 400 e 700. A fonte vai empacotada, sem CDN.

A escolha veio de nove famílias, medidas no Chromium. As três finalistas passaram pela tela Hoje, com textos de dose.

| Família | Zero sem corte | I, l e 1 distintos | Tabular em 400 e 700 | Decisão |
|---|---|---|---|---|
| Reddit Sans | sim | sim, l com curva | sim | escolhida: tom acolhedor e algarismo largo |
| IBM Plex Sans | sim | sim, I com serifa | sim | finalista: cara técnica |
| Source Sans 3 | sim | sim, l com curva | sim | finalista: parece menor nos mesmos 18 px |
| Onest | sim | não | sim | fora |
| Wix Madefor Text | sim | não | não | fora |
| Commissioner, Golos Text | sim | sim | não | fora |
| Andika | sim | sim | sim | fora: só tem dois pesos |
| Ubuntu Sans | sim | sim | sim | fora: marca forte de outro produto |

A primeira versão usava Atkinson Hyperlegible Next. Ela saiu porque o zero cortado pesava em “600 mg”.

| Token | Tamanho | Peso | Uso |
|---|---|---|---|
| `t-dado` | 32 px | 700 | dias restantes |
| `t-tela` | 26 px | 700 | título da tela |
| `t-titulo` | 22 px | 700 | seção, nome do remédio em destaque |
| `t-base` | 18 px | 400 ou 700 | texto, campo e botão |
| `t-menor` | 16 px | 400 | apoio, autor e hora |
| navegação | 15 px | 400 ou 700 | rótulo da barra de baixo |

Altura de linha: 1,45 no texto e 1,2 no título. Hora e quantidade usam algarismo tabular. O texto acompanha a escala do sistema, e nenhum bloco tem altura fixa.

Com a letra do sistema a partir de 1,3, a coluna estreita passa para a linha de baixo. Ela ocupa a largura toda. Vale para as linhas de lista e para a ficha. O porta-comprimidos empilha os três períodos. Só o rótulo da navegação para de crescer, em 1,15: acima disso, os quatro destinos não cabem em 320 px.

## Espaço, raio e elevação

- Espaço: 4, 8, 12, 16, 24, 32 e 48 px. A margem lateral é 16 px no celular e 48 px no computador.
- Dentro de um grupo, use até 12 px. Entre grupos, use 24 px.
- Raio: 10 px em controle e bloco, 6 px em item interno. A cápsula é redonda porque representa um comprimido.
- Borda separa os blocos. Sombra só existe na lista aberta do seletor.
- No escuro, a superfície mais alta é a mais clara.
- Movimento: só a folha sobe, em 200 ms. O ajuste de movimento reduzido do sistema a desliga.

## Medidas de tela

| Regra | Valor |
|---|---|
| Alvo de toque | 48 px no mínimo, 52 px em campo e ação principal |
| Largura mínima | 360 px sem rolagem horizontal; verificado também em 320 px |
| Quebra para computador | 960 px |
| Celular | navegação embaixo, ação principal fixa acima dela |
| Computador | navegação lateral de 248 px, ação principal no topo à direita |
| Conteúdo | 1080 px no máximo; formulário com 560 px |

Cada tela tem um só botão preenchido. Os outros têm contorno.

## Ícones

Use `phosphor-react-native` 3.0.6, peso `regular`. O item ativo da navegação usa `fill`. O pacote exige `react-native-svg`. Lucide não entra.

O ícone anda sem moldura, na cor do texto. Ícone sem rótulo só existe em fechar, anterior, próximo, mais e menos, sempre com nome acessível.

| Conceito | Ícone | Conceito | Ícone |
|---|---|---|---|
| Hoje | `Sun` | Dose e remédios | `Pill` |
| Linha do tempo | `Notebook` | Refeição | `ForkKnife` |
| Equipe | `UsersThree` | Líquido | `Drop` |
| Registrar | `PencilLine` | Sinal vital | `Heartbeat` |
| Dar entrada | `Package` | Higiene | `Shower` |
| Reposição | `ShoppingBag` | Evacuação | `Toilet` |
| Receita | `Prescription` | Sono | `Moon` |
| Injetável | `Syringe` | Diário | `Smiley` |
| Gotas | `Eyedropper` | Ocorrência | `Warning` |
| Plantão | `IdentificationBadge` | Dose atrasada | `ClockCountdown` |
| Histórico de alterações | `ClockCounterClockwise` | Conflito | `ArrowsSplit` |
| Data | `CalendarBlank` | Não enviado | `CloudSlash` |
| Hora | `Clock` | Anulado | `Prohibit` |
| Mais (outras telas) | `DotsThreeCircle` | Avisos | `Bell` |
| Pessoa cuidada | `User` | Aparência | `CircleHalf` |
| Sair da conta | `SignOut` | | |

Os controles usam outros ícones:

| Controle | Ícone | Rótulo visível |
|---|---|---|
| Fechar | `X` | dispensado |
| Anterior e próximo | `CaretLeft` e `CaretRight` | dispensado |
| Mais e menos | `Plus` e `Minus` | dispensado |
| Abrir a lista | `CaretDown` | o do campo |
| Marcado | `Check` | o da opção |
| Mostrar e ocultar senha | `Eye` e `EyeSlash` | obrigatório |
| Copiar | `Copy` | obrigatório |
| Convidar | `UserPlus` | obrigatório |

## Componentes

Nenhum controle é nativo. Todos têm papel de acessibilidade, estado anunciado e uso por teclado na web.

| Componente | Forma | Comportamento |
|---|---|---|
| Botão | preenchido, contorno ou texto; 48 ou 52 px | verbo no rótulo; o recado repete o verbo |
| Campo | rótulo em cima, borda de 2 px | erro embaixo, em texto; verifica ao sair e ao salvar |
| Seletor | botão com seta e lista | setas, Enter e Esc; na folha, a lista abre no fluxo |
| Data | botão com o dia, abre o mês na folha | setas andam por dia e por semana; dia futuro fica desabilitado; em 360 px, cada dia tem 48 px |
| Hora | valor digitável com botão de relógio | os dois-pontos entram sozinhos; hora impossível avisa logo; o relógio pede hora e minutos |
| Escolha de remédio | busca em cima, linhas de remédio embaixo | ignora acento e maiúscula; sem resultado, oferece o cadastro |
| Número | valor digitável entre menos e mais | o passo depende do campo, como 50 ml |
| Rádio | caixas em duas colunas | seta troca a opção; a escolhida ganha fundo, borda e peso |
| Tipo de cuidado | grade de três colunas com ícone | é um rádio; nasce em Refeição |
| Caixa | quadrado de 28 px, linha inteira tocável | Espaço marca |
| Barra de filtro | recorte à esquerda: dia, depois tipo | quebra em duas linhas com texto ampliado |
| Porta-comprimidos | três compartimentos com cápsulas e contagem | toque leva às doses daquele período |
| Ficha | pares de rótulo e valor | folha no celular, painel lateral no computador; campo vazio some |
| Linha de remédio | dias restantes à esquerda, nome e situação | prazo baixo ganha `marca`; só se necessário mostra doses |
| Item da linha do tempo | hora, ícone, fato, observação, autor e gravação | anulado fica riscado, com motivo; divergente leva `marca` e os autores |
| Aviso | `marca` para verificar, `vermelha-fraca` para atraso | diz o fato e oferece a ação que resolve |
| Folha | sobe de baixo no celular, centro no computador | fecha com botão, Esc e toque fora; devolve o foco |
| Recado | faixa acima da ação, por 4,5 s; falha, por 8 s | um por vez, em fila; anunciado ao leitor de tela |
| Estado vazio | título, frase e ação | sem ilustração |
| Senha | campo com botão de mostrar | aceita colar e gerenciador de senha |
| Escolha com consequência | rádio em coluna, com uma frase embaixo | nasce sem resposta em conflito e em convite |
| Horários | etiquetas com botão de tirar, mais “Horário” | ficam em ordem; sem horário, o app não salva |
| Dias da semana | sete caixas numa linha | leitor de tela ouve o nome inteiro do dia |
| Alteração | valor antigo riscado, valor novo em `caneta` | o leitor de tela ouve “era” e “agora” |
| Etapas da reposição | três traços com rótulo | a etapa atual fica em negrito |

Forma da cápsula: cheia é dose dada, vazia é pendente, meia vermelha é atrasada e meia amarela é conflito. O texto do compartimento repete a situação.

## Decisões de uso

| Decisão | Motivo |
|---|---|
| Registrar abre em Refeição, com a refeição da hora | cumpre três toques: Registrar, resposta, Salvar. Outro tipo custa um toque a mais |
| O relato anterior aparece antes da pergunta | a spec pede o relato anterior à vista antes de gravar |
| Dose abre folha com “Dada” escolhida | dois toques, e a folha mostra nome, quantidade e hora antes de salvar |
| Quatro itens na navegação | Reposição mora em Remédios, na ficha. Registrar é ação, não lugar |
| Remédios mostra dias, não quantidade | a pergunta da tela é quando acaba |
| Quantidade aplicada nasce vazia, sem botões de mais e menos | valor inicial seria uma sugestão de dose |
| O último local usado aparece como texto | o app informa, e quem aplica escolhe |
| “Começar agora” não marca horário nenhum | marcar por conta própria poderia recriar dose já dada |
| Alterar prescrição tem uma etapa de revisão | o antigo e o novo lado a lado pegam o engano antes de salvar |
| Dose já registrada pergunta o que aconteceu, com `É a mesma dose` em destaque | a resposta segura é a que não grava |
| Conflito não tem resposta padrão | cada resposta altera o estoque ou anula um registro |
| Só o responsável vê “Voltar à prescrição anterior” | é a regra da spec |
| Erro de acesso não diz se errou telefone ou senha | não revela quem tem conta |

## O que vem do referencia-mobile

Inventário de `apps/mobile`, feito por leitura do código, sem abrir o app.

| Seção | Pega | Não pega | Por quê |
|---|---|---|---|
| Entrada | mostrar e ocultar senha, erro no campo | círculos decorativos, conta Google, cadastro | o login usa telefone e senha, e a conta nasce por convite |
| Navegação | barra embaixo com rótulo | botão central, troca de aba por gesto | são quatro lugares; Registrar fica fixo na tela |
| Início | dose do dia e alerta no topo | saudação, carrossel, atalhos em caixas | há uma só pessoa cuidada, e o turno vem primeiro |
| Doses | navegação por dia com setas | filtro por situação, barra de progresso | o porta-comprimidos responde às duas perguntas |
| Estoque | aviso de estoque baixo | ordem alfabética, emoji de categoria, etiquetas, nome cortado | o menor prazo vem primeiro, e nome de remédio nunca se corta |
| Seletor, data e hora | abrir em folha, sem controle nativo | sombra em cada campo | borda separa; sombra fica só no que flutua |
| Cores e ícones | nada | caramelo, azul e lucide | o Lilica tem identidade própria |

## Pontos decididos depois do protótipo

O maestro respondeu em 2026-12-22.

| Ponto | Decisão |
|---|---|
| Tamanho mínimo da senha | 8 caracteres, como na spec de máquina |
| Texto do termo de dados | texto curto num arquivo só, com versão de rascunho. O humano aprova antes da publicação |
| Fim do estado `conferir antes de dar` | termina com o registro da dose, depois da confirmação que a API exige (409 `conferir_antes`) |
| Telefone 192 na tela de conflito | fica como apoio, sem orientar conduta médica |
| Exportar e apagar dados, do RF-14 | na tela da pessoa cuidada, só para o responsável. Apagar pede a senha e o nome digitado, e fica separado de exportar |

## Verificação

Chromium, em 360 x 800 e 1280 x 800, nos dois temas. São 38 casos, e os 28 das páginas novas também passam por 320 px.

- Nenhuma rolagem horizontal, inclusive com texto a 200% em 360 px.
- Controles com 48 px ou mais. Exceção: o dia da semana tem 48 px de altura e cerca de 46 px de largura em 360 px.
- Fluxos testados por script, com teclado no seletor e no calendário.
- `detectar.py` sem achado de erro.
- As regras de `checks_tela.js` acusam `cromo-fixo` em 1280 px. É falso positivo: a regra soma a altura da navegação lateral.

Não testado: aparelho Android real, leitor de tela e teclado virtual.
