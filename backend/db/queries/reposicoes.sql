-- Em curso é `aberta` ou `receita_solicitada` (RF-09).
-- Aqui o parâmetro é `sqlc.arg`: com `sqlc.embed`, o sqlc 1.31.1 erra a forma com arroba.

-- name: ReposicaoFuso :one
SELECT fuso FROM pacientes WHERE id = sqlc.arg('paciente_id');

-- name: ReposicaoPrescricoes :many
-- As que ainda podem gerar dose hoje ou depois.
SELECT * FROM prescricoes
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND (fim IS NULL OR fim >= sqlc.arg('hoje')::date)
ORDER BY inicio, id;

-- name: ReposicaoDosesDadas :many
-- Só a dose dada fecha o horário. A recusada ainda pode ser dada (RF-30).
SELECT prescricao_id::uuid AS prescricao_id, prevista_para::timestamptz AS prevista_para
FROM registros
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND resultado = 'dada' AND anulado_em IS NULL
  AND prevista_para >= sqlc.arg('de')::timestamptz AND prevista_para < sqlc.arg('ate')::timestamptz;

-- name: ReposicaoExisteEmCurso :one
SELECT EXISTS (
  SELECT 1 FROM reposicoes
  WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
    AND situacao IN ('aberta', 'receita_solicitada'));

-- name: ReposicaoAbrir :one
INSERT INTO reposicoes (paciente_id, remedio_id, criada_em, situacao_desde)
VALUES (sqlc.arg('paciente_id'), sqlc.arg('remedio_id'), sqlc.arg('agora')::timestamptz, sqlc.arg('agora')::timestamptz)
RETURNING id;

-- name: ReposicaoEncerrar :exec
UPDATE reposicoes SET situacao = sqlc.arg('situacao'), situacao_desde = sqlc.arg('agora')
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND situacao IN ('aberta', 'receita_solicitada');

-- name: ReposicaoAssumir :execrows
UPDATE reposicoes SET responsavel_id = sqlc.arg('usuario_id')::uuid
WHERE id = sqlc.arg('id') AND paciente_id = sqlc.arg('paciente_id')
  AND situacao IN ('aberta', 'receita_solicitada');

-- name: ReposicaoPedirReceita :execrows
-- Repetir o pedido preserva a hora: ela conta os três dias parados.
UPDATE reposicoes
SET situacao = 'receita_solicitada',
    situacao_desde = CASE situacao WHEN 'aberta' THEN sqlc.arg('agora')::timestamptz ELSE situacao_desde END
WHERE id = sqlc.arg('id') AND paciente_id = sqlc.arg('paciente_id')
  AND situacao IN ('aberta', 'receita_solicitada');

-- name: ReposicaoListar :many
-- Com `id`, só aquela. Sem ele, todas as em curso do paciente.
SELECT sqlc.embed(p), sqlc.embed(m), u.nome AS responsavel_nome
FROM reposicoes p
JOIN remedios m ON m.paciente_id = p.paciente_id AND m.id = p.remedio_id
LEFT JOIN usuarios u ON u.id = p.responsavel_id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.situacao IN ('aberta', 'receita_solicitada')
  AND p.id = coalesce(sqlc.narg('id')::uuid, p.id)
ORDER BY p.criada_em, p.id;
