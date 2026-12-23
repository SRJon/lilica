-- O plantão dura no máximo 24 horas (RF-11). O intervalo é em horas porque
-- '1 day' muda de tamanho com o fuso da conexão.
-- Aqui o parâmetro é `sqlc.arg`: com `sqlc.embed`, o sqlc 1.31.1 erra a forma com arroba.

-- name: PlantaoTravarPaciente :exec
-- NO KEY: quem grava registro do paciente não espera por esta trava.
SELECT id FROM pacientes WHERE id = sqlc.arg('paciente_id') FOR NO KEY UPDATE;

-- name: PlantaoAberto :one
SELECT sqlc.embed(p), u.nome AS cuidadora_nome
FROM plantoes p
JOIN usuarios u ON u.id = p.cuidadora_id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.fim IS NULL
  AND p.inicio > sqlc.arg('agora')::timestamptz - interval '24 hours';

-- name: PlantaoAnterior :one
SELECT sqlc.embed(p), u.nome AS cuidadora_nome
FROM plantoes p
JOIN usuarios u ON u.id = p.cuidadora_id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.id <> sqlc.arg('atual')
ORDER BY p.inicio DESC, p.fim DESC, p.id DESC
LIMIT 1;

-- name: PlantaoAbrir :exec
INSERT INTO plantoes (paciente_id, cuidadora_id, inicio)
VALUES (sqlc.arg('paciente_id'), sqlc.arg('cuidadora_id'), sqlc.arg('inicio'));

-- name: PlantaoEncerrar :exec
-- O plantão já vencido termina no limite dele, e não agora.
UPDATE plantoes
SET fim = greatest(inicio, least(sqlc.arg('agora')::timestamptz, inicio + interval '24 hours'))
WHERE paciente_id = sqlc.arg('paciente_id') AND fim IS NULL
  AND cuidadora_id = coalesce(sqlc.narg('cuidadora_id')::uuid, cuidadora_id);

-- name: PlantaoVencer :execrows
UPDATE plantoes
SET fim = inicio + interval '24 hours'
WHERE fim IS NULL AND inicio <= sqlc.arg('agora')::timestamptz - interval '24 hours';

-- name: PlantaoRegistros :many
-- Registros não anulados do início do turno anterior ao início do atual, de
-- qualquer autor. Vai além do fim gravado: quem ficou 30 horas também anotou
-- depois das 24, e quem assume precisa ver. O limite guarda os mais recentes. A divergência compara também com relato de fora do turno (RF-24).
SELECT sqlc.embed(r), a.nome AS autor_nome, m.nome AS remedio_nome, m.unidade, c.nome AS resolvido_por_nome,
  (r.tipo = 'refeicao' AND EXISTS (
    SELECT 1 FROM registros o
    WHERE o.paciente_id = r.paciente_id AND o.dia = r.dia AND o.tipo = 'refeicao' AND o.anulado_em IS NULL
      AND o.dados ->> 'refeicao' = r.dados ->> 'refeicao'
      AND o.dados ->> 'comeu' <> r.dados ->> 'comeu'))::boolean AS divergente
FROM plantoes p
JOIN registros r ON r.paciente_id = p.paciente_id AND r.ocorrido_em >= p.inicio 
JOIN plantoes atual ON atual.id = sqlc.arg('atual') AND atual.paciente_id = p.paciente_id AND r.ocorrido_em < atual.inicio
JOIN usuarios a ON a.id = r.autor_id
LEFT JOIN remedios m ON m.id = r.remedio_id
LEFT JOIN usuarios c ON c.id = r.conflito_resolvido_por
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.id = sqlc.arg('plantao') AND r.anulado_em IS NULL
ORDER BY r.ocorrido_em DESC, r.id DESC
LIMIT 200;
