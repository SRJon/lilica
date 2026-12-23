-- name: HistoricoGravar :one
-- Só grava em remédio do paciente. Nenhuma linha quer dizer que o remédio não é dele.
-- A hora vem de clock_timestamp: now() é o início da transação, e empataria duas
-- alterações da mesma transação ou inverteria quem esperou a trava do remédio.
INSERT INTO alteracoes (paciente_id, remedio_id, autor_id, criada_em, motivo, item_tipo, item_id, valor_antigo, valor_novo)
SELECT r.paciente_id, r.id, sqlc.arg('autor_id')::uuid, clock_timestamp(), sqlc.arg('motivo')::text,
  sqlc.arg('item_tipo')::text, sqlc.arg('item_id')::uuid, sqlc.narg('valor_antigo')::jsonb, sqlc.arg('valor_novo')::jsonb
FROM remedios r
WHERE r.paciente_id = sqlc.arg('paciente_id') AND r.id = sqlc.arg('remedio_id')
RETURNING id;

-- name: HistoricoRemedioExiste :one
SELECT EXISTS (
  SELECT 1 FROM remedios WHERE paciente_id = sqlc.arg('paciente_id') AND id = sqlc.arg('remedio_id')
)::boolean;

-- name: HistoricoListar :many
SELECT a.id, a.autor_id, u.nome AS autor_nome, a.criada_em, a.motivo, a.item_tipo, a.item_id,
  a.valor_antigo, a.valor_novo
FROM alteracoes a
JOIN usuarios u ON u.id = a.autor_id
WHERE a.paciente_id = sqlc.arg('paciente_id') AND a.remedio_id = sqlc.arg('remedio_id')
ORDER BY a.criada_em DESC, a.id DESC;
