-- name: DoseInserir :execrows
-- Nenhuma linha quer dizer que o id já existe, talvez em outro paciente.
-- `now()` é a hora do início da transação, anterior à espera pela trava do
-- remédio. O relógio real põe a dose que esperou uma troca depois dela (RF-32).
INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, gravado_em, dia, texto, motivo, remedio_id,
  prescricao_id, prevista_para, resultado, quantidade, local_aplicacao, fora_do_limite, conflito_com)
VALUES (sqlc.arg('id'), sqlc.arg('paciente_id'), 'dose', sqlc.arg('autor_id'), sqlc.arg('ocorrido_em'), clock_timestamp(),
  sqlc.arg('dia'), sqlc.arg('texto'), sqlc.arg('motivo'), sqlc.arg('remedio_id'), sqlc.arg('prescricao_id'),
  sqlc.narg('prevista_para'), sqlc.arg('resultado'), sqlc.narg('quantidade'), sqlc.narg('local_aplicacao'),
  sqlc.arg('fora_do_limite'), sqlc.narg('conflito_com'))
ON CONFLICT (id) DO NOTHING;

-- name: DoseMarcarConflito :exec
-- O banco aceita um conflito por registro. O que já teve um fica como está.
UPDATE registros SET conflito_com = sqlc.arg('dose')::uuid
WHERE paciente_id = sqlc.arg('paciente_id') AND id = ANY (sqlc.arg('relatos')::uuid[]) AND conflito_com IS NULL;
