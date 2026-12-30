-- Aqui o parâmetro é `sqlc.arg`: com `sqlc.embed`, o sqlc 1.31.1 erra a forma com arroba.

-- name: DoseRelatosDoDia :many
-- Todos os relatos de dose do dia, com os anulados: os do horário previsto e os do
-- fato. A dose das 23h50 dada à 0h10 é da véspera, mas pesa nas pendentes de hoje.
SELECT sqlc.embed(r), a.nome AS autor_nome, c.nome AS resolvido_por_nome, n.nome AS anulado_por_nome,
  p.encerrada_em AS prescricao_encerrada_em, p.fim AS prescricao_fim,
  p.criada_em AS prescricao_criada_em
FROM registros r
JOIN prescricoes p ON p.paciente_id = r.paciente_id AND p.remedio_id = r.remedio_id AND p.id = r.prescricao_id
JOIN usuarios a ON a.id = r.autor_id
LEFT JOIN usuarios c ON c.id = r.conflito_resolvido_por
LEFT JOIN usuarios n ON n.id = r.anulado_por
WHERE r.paciente_id = sqlc.arg('paciente_id') AND r.tipo = 'dose'
  AND ((r.prevista_para >= sqlc.arg('de')::timestamptz AND r.prevista_para < sqlc.arg('ate')::timestamptz)
    OR r.dia = sqlc.arg('dia')::date)
ORDER BY r.ocorrido_em, r.gravado_em, r.id;

-- name: DosePrescricoesDoDia :many
-- As prescrições vigentes no dia, mais as que já têm relato nele. A encerrada e a
-- só se necessário vêm também: quem decide se há dose com horário é o pacote agenda.
SELECT sqlc.embed(p), m.nome AS remedio_nome, m.unidade, m.via
FROM prescricoes p
JOIN remedios m ON m.paciente_id = p.paciente_id AND m.id = p.remedio_id
WHERE p.paciente_id = sqlc.arg('paciente_id')
  AND ((p.inicio <= sqlc.arg('dia')::date AND (p.fim IS NULL OR p.fim >= sqlc.arg('dia')::date))
    OR p.id = ANY (sqlc.arg('com_relato')::uuid[]));

-- name: DoseSeNecessarioVigentes :many
-- A encerrada não vale no dia do encerramento, como na troca com `comecar_agora`. `ate`
-- é o fim do dia no fuso do paciente. O remédio parado sai de qualquer dia: a encerrada
-- hoje ainda valeria na lista de ontem.
SELECT sqlc.embed(p), m.nome AS remedio_nome, m.unidade, m.via
FROM prescricoes p
JOIN remedios m ON m.paciente_id = p.paciente_id AND m.id = p.remedio_id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.tipo = 'se_necessario'
  AND p.inicio <= sqlc.arg('dia')::date AND (p.fim IS NULL OR p.fim >= sqlc.arg('dia')::date)
  AND (p.encerrada_em IS NULL OR p.encerrada_em >= sqlc.arg('ate')::timestamptz)
  AND NOT EXISTS (
    SELECT 1 FROM paradas d
    WHERE d.paciente_id = p.paciente_id AND d.remedio_id = p.remedio_id AND d.voltou_em IS NULL)
ORDER BY m.nome, p.id;

-- name: DoseUltimas :many
-- A última dose dada de cada remédio, de qualquer dia e de qualquer prescrição
-- dele: a troca de prescrição não esconde a dose recente. O critério de dose dada
-- é o de `foiDada`, no pacote dose. Altere os dois juntos.
SELECT DISTINCT ON (r.remedio_id) r.remedio_id::uuid AS remedio_id, r.id, r.autor_id, a.nome AS autor_nome,
  r.ocorrido_em, r.local_aplicacao
FROM registros r
JOIN usuarios a ON a.id = r.autor_id
WHERE r.paciente_id = sqlc.arg('paciente_id') AND r.tipo = 'dose' AND r.remedio_id = ANY (sqlc.arg('remedios')::uuid[])
  AND r.resultado = 'dada' AND r.anulado_em IS NULL
  AND (NOT sqlc.arg('so_com_local')::boolean OR r.local_aplicacao IS NOT NULL)
ORDER BY r.remedio_id, r.ocorrido_em DESC, r.gravado_em DESC, r.id DESC;
