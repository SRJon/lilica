-- name: RemedioInserir :one
-- RF-07: o mesmo id não grava duas vezes. Sem linha devolvida, o id já existe.
INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, validade_aberto_dias, exige_receita,
  prazo_aviso_dias, saldo_minimo_doses)
VALUES (sqlc.arg('id'), sqlc.arg('paciente_id'), sqlc.arg('nome'), sqlc.arg('unidade'), sqlc.arg('via'),
  sqlc.arg('rendimento'), sqlc.arg('validade_aberto_dias'), sqlc.arg('exige_receita'),
  sqlc.arg('prazo_aviso_dias'), sqlc.arg('saldo_minimo_doses'))
ON CONFLICT (id) DO NOTHING
RETURNING *;

-- name: RemedioDoAutor :one
-- O autor do cadastro mora no histórico: é a alteração sem valor antigo.
SELECT r.* FROM remedios r
WHERE r.id = sqlc.arg('id') AND r.paciente_id = sqlc.arg('paciente_id')
  AND EXISTS (
    SELECT 1 FROM alteracoes a
    WHERE a.paciente_id = r.paciente_id AND a.remedio_id = r.id AND a.item_tipo = 'remedio'
      AND a.valor_antigo IS NULL AND a.autor_id = sqlc.arg('autor_id'));

-- name: RemedioLer :one
SELECT * FROM remedios WHERE id = sqlc.arg('id') AND paciente_id = sqlc.arg('paciente_id');

-- name: RemedioListar :many
-- Só os em uso. Os parados vêm de `ParadasAbertas`.
SELECT * FROM remedios m
WHERE m.paciente_id = sqlc.arg('paciente_id')
  AND NOT EXISTS (
    SELECT 1 FROM paradas d
    WHERE d.paciente_id = m.paciente_id AND d.remedio_id = m.id AND d.voltou_em IS NULL)
ORDER BY lower(m.nome), m.id;

-- name: RemedioAlterar :one
UPDATE remedios SET nome = sqlc.arg('nome'), unidade = sqlc.arg('unidade'), via = sqlc.arg('via'),
  rendimento = sqlc.arg('rendimento'), validade_aberto_dias = sqlc.arg('validade_aberto_dias'),
  exige_receita = sqlc.arg('exige_receita'), prazo_aviso_dias = sqlc.arg('prazo_aviso_dias'),
  saldo_minimo_doses = sqlc.arg('saldo_minimo_doses')
WHERE id = sqlc.arg('id') AND paciente_id = sqlc.arg('paciente_id')
RETURNING *;

-- name: RemedioUnidadeEmUso :one
-- O movimento e a prescrição guardam só o número, que vale na unidade do remédio.
SELECT (EXISTS (
  SELECT 1 FROM movimentos_estoque m
  WHERE m.paciente_id = sqlc.arg('paciente_id') AND m.remedio_id = sqlc.arg('remedio_id'))
OR EXISTS (
  SELECT 1 FROM prescricoes p
  WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.remedio_id = sqlc.arg('remedio_id')))::boolean AS em_uso;

-- name: RemedioPrescricoes :many
-- As em vigor hoje e as que começam amanhã. A trocada antes de começar tem o fim
-- antes do início, e a encerrada por `comecar_agora` já não vale.
SELECT sqlc.embed(p), u.nome AS autor_nome,
  EXISTS (SELECT 1 FROM prescricoes a WHERE a.serie_id = p.serie_id AND a.substituida_por = p.id) AS tem_anterior
FROM prescricoes p
JOIN usuarios u ON u.id = p.autor_id
WHERE p.paciente_id = sqlc.arg('paciente_id') AND p.remedio_id = sqlc.arg('remedio_id')
  AND p.inicio <= sqlc.arg('hoje')::date + 1
  AND (p.fim IS NULL OR p.fim >= greatest(p.inicio, sqlc.arg('hoje')::date))
  AND p.encerrada_em IS NULL
ORDER BY p.inicio, p.criada_em, p.id;

-- name: RemedioEmbalagemAberta :one
SELECT sqlc.embed(e), u.nome AS autor_nome
FROM embalagens_abertas e
JOIN usuarios u ON u.id = e.autor_id
WHERE e.paciente_id = sqlc.arg('paciente_id') AND e.remedio_id = sqlc.arg('remedio_id') AND e.encerrada_em IS NULL;

-- name: RemedioUltimoLocal :one
-- RF-37: vale a hora do fato, e a dose anulada não conta.
SELECT local_aplicacao::text AS local_aplicacao, ocorrido_em
FROM registros
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND tipo = 'dose' AND resultado = 'dada' AND anulado_em IS NULL AND btrim(local_aplicacao) <> ''
ORDER BY ocorrido_em DESC, gravado_em DESC
LIMIT 1;
