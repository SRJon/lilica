# Veredito da rodada 2

- Objeções 1 a 11: REFUTADO.
- A correção abriu seis defeitos novos: 12 (P0), 13 (P1) e 14 a 17 (P2).
- O proponente corrigiu os seis depois do veredito. O geth não julgou essas correções.

| Objeção | Defeito | Correção |
|---|---|---|
| 12 | Dose dada depois de recusa virava conflito falso | A recusa não fecha a dose, RF-30 |
| 13 | Envio atrasado fora da chave não tinha regra | Dose gravada, marcada e avisada, RF-31 e RF-32 |
| 14 | Devolução sem hora do fato definida | A devolução herda a hora da dose anulada, RF-06 |
| 15 | Cuidadora removida não voltava | O responsável reativa o vínculo, RF-33 |
| 16 | Ninguém definido para resolver conflito | O responsável ou a cuidadora de plantão |
| 17 | "Relatos opostos" sem definição | Qualquer resposta diferente gera a marca |
