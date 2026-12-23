-- Consultas dos avisos do dia. `hoje` é a data no fuso do paciente.

-- name: AgendadorDiaHoraResumo :one
SELECT hora_resumo FROM pacientes WHERE id = sqlc.arg('paciente_id');

-- name: AgendadorDiaRemedios :many
SELECT id FROM remedios WHERE paciente_id = sqlc.arg('paciente_id') ORDER BY id;

-- name: AgendadorDiaReposicoesParadas :many
-- Em curso é `aberta` ou `receita_solicitada` (RF-09).
SELECT id, situacao FROM reposicoes
WHERE paciente_id = sqlc.arg('paciente_id') AND situacao IN ('aberta', 'receita_solicitada')
  AND situacao_desde <= sqlc.arg('ate')::timestamptz
ORDER BY id;

-- name: AgendadorDiaFrascosVencendo :many
-- Só o frasco em uso de remédio em uso: alguma prescrição ainda vale, ou começa
-- antes de o frasco vencer. A trocada antes de começar tem o fim antes do início.
SELECT e.id FROM embalagens_abertas e
WHERE e.paciente_id = sqlc.arg('paciente_id') AND e.encerrada_em IS NULL
  AND e.vence_em BETWEEN sqlc.arg('de')::date AND sqlc.arg('ate')::date
  AND EXISTS (
    SELECT 1 FROM prescricoes p
    WHERE p.paciente_id = e.paciente_id AND p.remedio_id = e.remedio_id AND p.encerrada_em IS NULL
      AND (p.fim IS NULL OR p.fim >= greatest(p.inicio, sqlc.arg('hoje')::date))
      AND p.inicio <= greatest(e.vence_em, sqlc.arg('hoje')::date))
ORDER BY e.id;
