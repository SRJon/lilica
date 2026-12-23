-- name: RegistroAnular :execrows
-- Nenhuma linha quer dizer que o registro já tem anulação. Duas ao mesmo tempo
-- disputam a linha, e a segunda relê o filtro depois da espera.
UPDATE registros
SET anulado_em = sqlc.arg('agora')::timestamptz, anulado_por = sqlc.arg('autor_id')::uuid, anulado_motivo = sqlc.arg('motivo')::text
WHERE id = sqlc.arg('id') AND paciente_id = sqlc.arg('paciente_id') AND anulado_em IS NULL;

-- name: RegistroDadaEmConflito :one
-- RF-05: outra dose dada, sem resposta, está em conflito com esta.
SELECT EXISTS (
  SELECT 1 FROM registros
  WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')::uuid AND tipo = 'dose'
    AND conflito_com = sqlc.arg('id')::uuid AND resultado = 'dada'
    AND conflito_resolucao IS NULL AND anulado_em IS NULL);

-- name: RegistroEncerrarConflitos :exec
-- Encerra os conflitos que a anulação deixou sem sentido. Os relatos em conflito
-- com o anulado voltam a valer (`dose_anulada`). O próprio anulado, quando era o
-- segundo relato, fica como em `mesma_dose`: sem valer e sem baixa.
UPDATE registros
SET conflito_resolucao = CASE WHEN id = sqlc.arg('id')::uuid THEN 'mesma_dose' ELSE 'dose_anulada' END,
    conflito_resolvido_por = sqlc.arg('autor_id')::uuid, conflito_resolvido_em = sqlc.arg('agora')::timestamptz
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')::uuid AND tipo = 'dose'
  AND conflito_com IS NOT NULL AND conflito_resolucao IS NULL
  AND (id = sqlc.arg('id')::uuid OR conflito_com = sqlc.arg('id')::uuid AND anulado_em IS NULL);
