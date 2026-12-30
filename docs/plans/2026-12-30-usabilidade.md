<!-- grau 1: sem spec. O plano e o contrato. -->
# Usabilidade: a tela parte da tarefa

As funções estão aprovadas. Quem usa é uma família e três cuidadoras, de idades distintas. A primeira queixa real foi não achar onde corrigir o nome de um remédio.

A pessoa abre a tela com uma tarefa em mente. A tela mostra essa tarefa com as palavras dela.

## Vocabulário

<!-- lint-ignore-bloco: deriva-terminologica — os textos citados são rótulos da tela -->

| Hoje | Passa a ser |
|---|---|
| Alterar cadastro, Cadastro | Corrigir nome ou dados, Dados do remédio |
| Dar entrada | Chegou remédio |
| Contar estoque | Contar o que tem |
| Alterar prescrição, Prescrição | Mudar dose ou horário, Dose e horários |
| Via | Como é dado |
| Movimentação do estoque | Entradas e saídas |
| Anular | Marcar como errado |

"Apagar" fica proibido para registro, porque o original continua visível. Código, rota e banco mantêm os nomes atuais. Só muda o texto da tela.

## Regras das duas frentes

- Cada frente altera só os arquivos dela. Arquivo da outra frente se pede ao maestro.
- Teste vermelho antes. Nome de tela no teste acompanha o vocabulário.
- Alvo de toque de 48 px, texto base de 18 px e ícones Phosphor. Nada de controle nativo.
- A tela passa pelo `verificar_tela.py` em todos os tamanhos, com letra grande incluída.
- Nenhum dado real. Nenhum push. O maestro publica depois que o humano vê as telas.

## Task 1: remédios

Branch `feat/ux-remedios`. Arquivos: `FichaDoRemedio`, `FormRemedio`, `FormEstoque`, `FormPrescricao`, `Movimentos`, `Historico`, `Remedios` e `Reposicoes`, com testes. Também `backend/internal/remedio`, `docs/api/openapi.yaml`, `app/src/api/tipos.ts` e `app/simulado`.

1. O botão "Editar" fica ao lado do nome, no topo da ficha. Ele abre o formulário com o nome em primeiro lugar.
2. O topo da ficha traz saldo, prazo e horários. Logo abaixo vem "O que você quer fazer?", com quatro ações. São elas "Chegou remédio", "Contar o que tem", "Mudar dose ou horário" e "Corrigir nome ou dados". Elas aparecem em 390x844 sem rolar, na ficha comum.
3. A ficha não tem botão fixo no rodapé.
4. "Entradas e saídas" e "Histórico de alterações" nascem recolhidos, com `aria-expanded`. Dose para conferir e orientação do médico nunca ficam recolhidas.
5. No formulário, o motivo só aparece quando muda algo além do nome. O servidor aceita motivo ausente ou vazio nesse caso, e grava `correção do nome`. Com outra mudança, a falta do motivo devolve 422, como hoje. O aplicativo já instalado, que envia motivo, continua funcionando.
6. O aviso ao responsável e os valores antigo e novo seguem iguais na correção do nome.
7. O cadastro novo mostra nome, unidade, via e quanto vem na embalagem. O resto fica em "Mais opções". Erro num campo recolhido abre o grupo e leva o foco até ele.

> nota: PUT sem motivo e sem mudança devolve a ficha, sem histórico e sem aviso. Assim, repetir um
> envio que ficou sem resposta não dá 422. PUT com motivo e sem mudança grava como antes.
>
> nota: outra pessoa pode mudar outro dado com o formulário aberto. Nesse caso o PUT só do nome
> devolve 422 em `motivo`. O aplicativo não pede motivo, porque salvar desfaria a mudança dela. O
> aviso manda conferir a ficha e mostra o nome escrito.
>
> nota: `prescrição` saiu de todo o texto dessas telas, e não só dos dois rótulos da tabela.
> Reversível.
>
> nota: o botão "Alterar cadastro" da seção de dados saiu da ficha. As duas entradas do topo
> levam ao mesmo formulário. Reversível.

## Task 2: avisos, navegação e registros

Branch `feat/ux-avisos`. Arquivos: `Hoje`, `ResumoDoDia`, `LinhaDoTempo`, `ItemDaLinha`, `Anular`, `Equipe`, `Conta` e `DadosDoPaciente`, com testes. Também `AtivarAvisos`, `Navegacao`, a tela nova `Mais` e as rotas dela.

1. Hoje mostra "Receba o lembrete na hora da dose", com "Ligar avisos", enquanto o aparelho não recebe. O convite fica abaixo da dose atrasada e da próxima dose. A permissão do sistema só abre depois do toque.
2. "Agora não" esconde o convite por 7 dias neste aparelho. Aviso bloqueado mostra como liberar, em passos curtos.
3. A aba "Equipe" vira "Mais". Ela lista Equipe, Avisos, Pessoa cuidada, Aparência e Sair da conta. A rota `/equipe` continua válida.
4. "Anular" vira "Marcar como errado". A folha explica que o registro continua visível, riscado, e que a dose volta ao estoque.

> nota: `/equipe` saiu das abas e virou tela empilhada, como `/equipe/paciente`. O Voltar
> do Android passa a cair em Mais. A rota é a mesma. Reversível.

> nota: o convite não aparece em `pendente`, com a permissão dada e o registro em curso.
> Nesse caso o app tenta sozinho, e a pessoa não tem o que fazer. A linha Avisos, em Mais, diz "Ainda não chegam neste aparelho". No iPhone sem a Lilica instalada, o
> convite mostra como instalar. Reversível.

> nota: responder "foi a mesma dose" também risca o segundo relato, e ele não está errado.
> A tela diz "Marcado como repetido". Só o motivo "Mesma dose", que o servidor grava em
> `backend/internal/dose/resolver.go`, separa esse caso de quem marcou à mão. Reversível.

> nota: a sessão que coordena as frentes liberou mais arquivos para esta task: `Conflito`,
> `Icone`, `e2e.spec.mjs` e `simulado.test.ts`. A spec da v1 ganhou a linha `mais`.

## Fora desta entrega

"Parar de usar" um remédio altera o banco e a regra de dose. Ele ganha spec própria e passa pelo consenso antes.

## Prova final

O maestro junta as frentes, executa a suíte inteira e o roteiro de ponta a ponta. Depois, cada cuidadora faz quatro tarefas no próprio celular, sem ajuda. São elas: dar uma dose, corrigir um nome, registrar que chegou remédio e ligar o aviso.

<!-- lint-ignore-fim -->
