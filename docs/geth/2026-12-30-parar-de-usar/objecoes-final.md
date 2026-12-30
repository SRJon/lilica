# Objeções sobre a versão 1bf61fc

O geth leu só o requisito e a spec, sem o código. Foram duas P0 e três P1.

1. **P0, prescrição trocada antes da parada.** A antiga, já encerrada, não tem tratamento. Sem `parada_id`, a dose de ontem dela continua cobrada. Com `parada_id`, o desfazer reabre a antiga junto com a atual, e ficam duas doses ativas. Refuta: regra e RF para alterar A para B, parar e desfazer, ou `arquivo:linha` que mostre que a dose de A já não entra na lista.
2. **P0, engano corrigido que deixa a dose muda.** Parar às 7h55 e desfazer às 8h05 põe a dose das 8h em "conferir antes", sem aviso de atraso. Refuta: um aviso posterior para essa dose, ou aceite explícito do humano.
3. **P1, volta concorrente.** `POST /prescricoes` com parada já encerrada não tem resposta definida nem trava declarada. Refuta: regra e RF para duas voltas com o mesmo id, reenvio após resposta perdida e prescrição nova concorrente com a parada.
4. **P1, volta da etapa 2 para a 1.** O app novo também volta, e nenhuma tela desfaz a parada enquanto as 24 horas correm. Refuta: a etapa 1 já leva a tela de desfazer e voltar, ou há procedimento escrito.
5. **P1, volta no mesmo dia.** Dose das 8h dada, parada às 10h, volta às 11h com dose nova às 8h e 20h: a das 8h pode ser cobrada de novo. Refuta: `arquivo:linha` da regra atual, ou RF com esse caso.
