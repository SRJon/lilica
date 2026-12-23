-- Aqui o parâmetro é `sqlc.arg`: com `sqlc.embed`, o sqlc 1.31.1 erra a forma com arroba.

-- name: PrescricaoLer :one
-- `anterior_id` é a prescrição que esta substituiu.
SELECT sqlc.embed(p), u.nome AS autor_nome, a.id AS anterior_id
FROM prescricoes p
JOIN usuarios u ON u.id = p.autor_id
LEFT JOIN prescricoes a ON a.paciente_id = p.paciente_id AND a.remedio_id = p.remedio_id AND a.substituida_por = p.id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.id = sqlc.arg('id');

-- name: PrescricaoInserir :execrows
-- Nenhuma linha quer dizer que o id já existe, talvez em outro paciente.
INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, horarios_primeiro_dia,
  dias_semana, inicio, fim, fim_previsto, intervalo_minimo_min, maximo_dia, orientacao, referencia_dia, autor_id, criada_em)
VALUES (sqlc.arg('id'), sqlc.arg('paciente_id'), sqlc.arg('remedio_id'), sqlc.arg('serie_id'), sqlc.arg('tipo'),
  sqlc.narg('quantidade'), sqlc.arg('horarios'), sqlc.narg('horarios_primeiro_dia'), sqlc.arg('dias_semana'),
  sqlc.arg('inicio'), sqlc.narg('fim'), sqlc.narg('fim'), sqlc.narg('intervalo_minimo_min'), sqlc.narg('maximo_dia'), sqlc.arg('orientacao'),
  sqlc.narg('referencia_dia'), sqlc.arg('autor_id'), sqlc.arg('criada_em'))
ON CONFLICT (id) DO NOTHING;

-- name: PrescricaoFecharSerie :exec
-- Hoje passa a ser o último dia de toda a série. O fim que já passou fica como está.
UPDATE prescricoes SET fim = sqlc.arg('hoje')::date
WHERE paciente_id = sqlc.arg('paciente_id') AND serie_id = sqlc.arg('serie_id')
  AND encerrada_em IS NULL AND (fim IS NULL OR fim > sqlc.arg('hoje')::date);

-- name: PrescricaoEncerrarSerie :exec
-- Alcança também a já trocada hoje, que ainda geraria as doses do resto do dia.
UPDATE prescricoes SET encerrada_em = sqlc.arg('agora')::timestamptz
WHERE paciente_id = sqlc.arg('paciente_id') AND serie_id = sqlc.arg('serie_id')
  AND encerrada_em IS NULL AND (fim IS NULL OR fim >= sqlc.arg('hoje')::date);

-- name: PrescricaoSubstituir :exec
UPDATE prescricoes SET substituida_por = sqlc.arg('nova')::uuid
WHERE paciente_id = sqlc.arg('paciente_id') AND id = sqlc.arg('id');
