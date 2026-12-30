-- Aberta é a parada com `voltou_em` nulo. Desfeita é a que voltou com a mesma dose.
-- Aqui o parâmetro é `sqlc.arg`: com `sqlc.embed`, o sqlc 1.31.1 erra a forma com arroba.

-- name: ParadaLer :one
-- Sem linha, o id não existe ou é de outro remédio ou de outro paciente.
SELECT sqlc.embed(d), a.nome AS autor_nome
FROM paradas d
JOIN usuarios a ON a.id = d.autor_id
WHERE d.paciente_id = sqlc.arg('paciente_id') AND d.remedio_id = sqlc.arg('remedio_id') AND d.id = sqlc.arg('id');

-- name: ParadaPorID :one
-- Não filtra paciente nem remédio. Serve só para comparar o dono do id, e nada dela vai
-- para a resposta: a linha pode ser de outra família.
SELECT * FROM paradas WHERE id = sqlc.arg('id');

-- name: ParadaAberta :one
SELECT sqlc.embed(d), a.nome AS autor_nome
FROM paradas d
JOIN usuarios a ON a.id = d.autor_id
WHERE d.paciente_id = sqlc.arg('paciente_id') AND d.remedio_id = sqlc.arg('remedio_id') AND d.voltou_em IS NULL;

-- name: ParadasAbertas :many
-- Os remédios parados do paciente, da parada mais nova para a mais antiga.
SELECT sqlc.embed(d), m.nome AS remedio_nome, a.nome AS autor_nome
FROM paradas d
JOIN remedios m ON m.paciente_id = d.paciente_id AND m.id = d.remedio_id
JOIN usuarios a ON a.id = d.autor_id
WHERE d.paciente_id = sqlc.arg('paciente_id') AND d.voltou_em IS NULL
ORDER BY d.parado_em DESC, d.id;

-- name: ParadaPrescricoes :many
-- As que a parada encerrou. As colunas são as de `RemedioPrescricoes`, na mesma ordem,
-- para o Go converter uma linha na outra. Altere as duas juntas.
SELECT sqlc.embed(p), u.nome AS autor_nome,
  EXISTS (SELECT 1 FROM prescricoes a WHERE a.serie_id = p.serie_id AND a.substituida_por = p.id) AS tem_anterior
FROM prescricoes p
JOIN usuarios u ON u.id = p.autor_id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.remedio_id = sqlc.arg('remedio_id')
  AND p.parada_id = sqlc.arg('parada_id')::uuid
ORDER BY p.inicio, p.criada_em, p.id;

-- name: ParadasDoPeriodo :many
-- As que tocam o intervalo de `de`, inclusive, a `ate`, exclusive, e todas as abertas,
-- mesmo a posterior a ele. A que já voltou só entra se tocar: quem lista ontem estende
-- `ate` até agora, para achar a parada de hoje.
SELECT sqlc.embed(d), a.nome AS autor_nome
FROM paradas d
JOIN usuarios a ON a.id = d.autor_id
WHERE d.paciente_id = sqlc.arg('paciente_id')
  AND (d.voltou_em IS NULL
    OR (d.parado_em < sqlc.arg('ate')::timestamptz AND d.voltou_em > sqlc.arg('de')::timestamptz))
ORDER BY d.parado_em, d.id;

-- name: ParadasDesfeitasEntre :many
-- As desfeitas com a volta no intervalo, com as duas pontas.
SELECT * FROM paradas
WHERE paciente_id = sqlc.arg('paciente_id') AND desfeita
  AND voltou_em BETWEEN sqlc.arg('de')::timestamptz AND sqlc.arg('ate')::timestamptz
ORDER BY voltou_em, id;

-- name: ParadaNomeEmUso :one
-- RF-49: outro remédio em uso com o nome deste, sem contar caixa nem espaço nas pontas.
SELECT EXISTS (
  SELECT 1 FROM remedios m
  JOIN remedios o ON o.paciente_id = m.paciente_id AND o.id <> m.id AND lower(btrim(o.nome)) = lower(btrim(m.nome))
  WHERE m.paciente_id = sqlc.arg('paciente_id') AND m.id = sqlc.arg('remedio_id')
    AND NOT EXISTS (
      SELECT 1 FROM paradas d
      WHERE d.paciente_id = o.paciente_id AND d.remedio_id = o.id AND d.voltou_em IS NULL));

-- name: ParadaInserir :execrows
-- Nenhuma linha quer dizer que o id já existe, talvez em outro paciente.
INSERT INTO paradas (id, paciente_id, remedio_id, autor_id, motivo, parado_em)
VALUES (sqlc.arg('id'), sqlc.arg('paciente_id'), sqlc.arg('remedio_id'), sqlc.arg('autor_id'), sqlc.arg('motivo'),
  sqlc.arg('parado_em'))
ON CONFLICT (id) DO NOTHING;

-- name: ParadaEncerrarPrescricoes :execrows
-- Alcança a ativa e a que começa amanhã. A trocada com `comecar_agora`, a que já
-- terminou e a trocada antes de começar, com o fim antes do início, ficam como estão.
UPDATE prescricoes SET encerrada_em = sqlc.arg('agora')::timestamptz, parada_id = sqlc.arg('parada_id')::uuid
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND encerrada_em IS NULL AND (fim IS NULL OR fim >= greatest(inicio, sqlc.arg('hoje')::date));

-- name: ParadaVoltar :execrows
-- Nenhuma linha quer dizer que a parada já não está aberta.
UPDATE paradas SET voltou_em = sqlc.arg('agora')::timestamptz, voltou_por = sqlc.arg('autor_id')::uuid,
  desfeita = sqlc.arg('desfeita')
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id') AND id = sqlc.arg('id')
  AND voltou_em IS NULL;

-- name: ParadaReabrirPrescricoes :execrows
UPDATE prescricoes SET encerrada_em = NULL, parada_id = NULL
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND parada_id = sqlc.arg('parada_id')::uuid;
