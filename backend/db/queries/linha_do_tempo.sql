-- name: LinhaPagina :many
-- A posição é o par (ocorrido_em, id): registro que entra entre duas páginas não
-- desloca as seguintes. Sem posição, a página começa no mais novo.
SELECT id, ocorrido_em
FROM registros
WHERE paciente_id = sqlc.arg('paciente_id')
  AND (ocorrido_em, id) < (
    coalesce(sqlc.narg('ate_ocorrido_em')::timestamptz, 'infinity'),
    coalesce(sqlc.narg('ate_id')::uuid, '00000000-0000-0000-0000-000000000000'))
  AND (sqlc.narg('dia')::date IS NULL OR dia = sqlc.narg('dia')::date)
  AND (sqlc.narg('tipo')::text IS NULL OR tipo = sqlc.narg('tipo')::text)
  AND (sqlc.narg('refeicao')::text IS NULL OR dados ->> 'refeicao' = sqlc.narg('refeicao')::text)
ORDER BY ocorrido_em DESC, id DESC
LIMIT sqlc.arg('limite');

-- name: LinhaRegistros :many
-- RF-24: a divergência compara com todo relato válido da mesma refeição, mesmo o
-- que ficou em outra página ou fora do filtro.
SELECT sqlc.embed(r), a.nome AS autor_nome, m.nome AS remedio_nome, m.unidade,
  c.nome AS resolvido_por_nome, n.nome AS anulado_por_nome,
  (r.tipo = 'refeicao' AND r.anulado_em IS NULL AND EXISTS (
    SELECT 1 FROM registros o
    WHERE o.paciente_id = r.paciente_id AND o.dia = r.dia AND o.tipo = 'refeicao' AND o.anulado_em IS NULL
      AND o.dados ->> 'refeicao' = r.dados ->> 'refeicao'
      AND o.dados ->> 'comeu' <> r.dados ->> 'comeu'))::boolean AS divergente
FROM registros r
JOIN usuarios a ON a.id = r.autor_id
LEFT JOIN remedios m ON m.id = r.remedio_id
LEFT JOIN usuarios c ON c.id = r.conflito_resolvido_por
LEFT JOIN usuarios n ON n.id = r.anulado_por
WHERE r.paciente_id = sqlc.arg('paciente_id') AND r.id = ANY(sqlc.arg('ids')::uuid[])
ORDER BY r.ocorrido_em DESC, r.id DESC;
