# Requisito: parar de usar um remédio

O Lilica é um app de cuidado com uma pessoa idosa. Um responsável e três cuidadoras usam o app no celular. Uma família usa em produção, com dado real.

Remédio que parou, ou que foi cadastrado errado, não tem como sair da lista. A equipe precisa dessa ação.

O desenho precisa decidir:

1. O que acontece com as doses de hoje ainda pendentes, os lembretes, a dose atrasada, a reposição aberta, o frasco aberto e o conflito sem resposta.
2. O saldo que sobrou, e como o remédio volta a ser usado.
3. A dose registrada sem internet que chega depois da parada. Ela não pode sumir.
4. Quem pode parar, se pede motivo, e quem recebe aviso. Parar por engano é risco de saúde: a tela evita isso e permite desfazer.
5. O cadastro errado sem nenhum registro: apagar de verdade ou só parar.
6. O app já instalado, que não conhece a novidade, continua funcionando.

Restrições:

- Migração só aditiva, com o caminho de volta escrito.
- Registro, movimento de estoque e histórico de alterações só aceitam inserção. A anulação preserva o original.
- O app nunca calcula nem sugere dose.
- Log e push nunca levam nome de remédio, nome de pessoa nem conteúdo de registro.
- O desenho mais simples que cumpre o requisito ganha.
