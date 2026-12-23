-- name: DoseResolverComoAMais :execrows
-- RF-20: a dose fica válida. A linha do segundo relato só aceita uma resolução, e a
-- anulada não volta a valer.
UPDATE registros
SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = sqlc.arg('autor_id')::uuid,
    conflito_resolvido_em = sqlc.arg('agora')::timestamptz
WHERE id = sqlc.arg('id') AND paciente_id = sqlc.arg('paciente_id') AND tipo = 'dose' AND resultado = 'dada'
  AND conflito_com IS NOT NULL AND conflito_resolucao IS NULL AND anulado_em IS NULL;

-- name: DoseRegistroLer :one
SELECT sqlc.embed(r), a.nome AS autor_nome, m.nome AS remedio_nome, m.unidade,
  c.nome AS resolvido_por_nome, n.nome AS anulado_por_nome
FROM registros r
JOIN usuarios a ON a.id = r.autor_id
JOIN remedios m ON m.paciente_id = r.paciente_id AND m.id = r.remedio_id
LEFT JOIN usuarios c ON c.id = r.conflito_resolvido_por
LEFT JOIN usuarios n ON n.id = r.anulado_por
WHERE r.paciente_id = sqlc.arg('paciente_id') AND r.id = sqlc.arg('id') AND r.tipo = 'dose';
