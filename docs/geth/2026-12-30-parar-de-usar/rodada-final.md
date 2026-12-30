# Rodada final: cinco pontos sobre a versão 1bf61fc

O texto original de cada ponto, com o critério "Refuta", está em `objecoes-final.md`. A spec corrigida é `docs/specs/2026-12-30-parar-de-usar.html`. Os fatos marcados como executados saíram de teste temporário contra o código atual.

| Ponto | Resposta | Onde |
|---|---|---|
| 1 | Aceito. Executado: com A trocada por B e B encerrada, a dose de ontem de A sai `atrasada`. A lista passa a olhar a parada do remédio, e desfazer reabre só o que ela encerrou | Seções "O que acontece com cada item" e "Desfazer", RF-58 |
| 2 | Aceito. Push próprio `conferir_parada`, 15 minutos depois da volta, para toda a equipe | Seções "Desfazer" e "Quem pode, motivo e avisos", RF-59 e RF-60 |
| 3 | Parte já existe: `criar` trava e confere o reenvio antes de tudo (`backend/internal/prescricao/prescricao.go:139-144`). Executado: `TestRepetida`, `TestTrocaSimultanea` e `TestRelogioDepoisDaTrava` passam. A regra da parada foi escrita | Seção "Pedidos ao mesmo tempo", RF-61 a RF-63 |
| 4 | Aceito. A etapa 1 leva a ficha parada com Desfazer e Voltar a usar. A etapa 2 só acrescenta a rota e a tela de parar | Seções "Publicação em duas etapas" e "Caminho de volta", RF-64 |
| 5 | O código já resolve o caso citado (`backend/internal/prescricao/prescricao.go:153` e `162-176`). Executado: a lista sai `08:00=dada` e `20:00=pendente`, e `TestPrimeiraNoMeioDoDia` passa. Achei outro caso, o da dose dada adiantada, e ele virou regra | Seção "Voltar a usar", RF-65 e RF-66 |
