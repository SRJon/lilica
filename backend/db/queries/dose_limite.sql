-- name: DoseDadasDesde :many
-- As doses dadas do remédio, da mais nova para a mais antiga, de qualquer prescrição:
-- a troca não esconde a dose recente. Não há limite superior, porque a dose que chega
-- atrasada precisa ver as posteriores. O critério de dose dada é o de `foiDada`, no
-- pacote dose. Altere os dois juntos.
SELECT r.ocorrido_em, a.nome AS autor_nome
FROM registros r
JOIN usuarios a ON a.id = r.autor_id
WHERE r.paciente_id = sqlc.arg('paciente_id') AND r.tipo = 'dose' AND r.remedio_id = sqlc.arg('remedio_id')::uuid
  AND r.resultado = 'dada' AND r.anulado_em IS NULL AND r.ocorrido_em >= sqlc.arg('desde')
ORDER BY r.ocorrido_em DESC, r.gravado_em DESC, r.id DESC;
