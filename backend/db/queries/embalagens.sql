-- Consultas do pacote armario: repetição do envio e embalagem aberta.

-- name: ArmarioMovimento :one
-- Sem filtro de paciente de propósito: quem chama compara o dono e recusa com 409.
SELECT * FROM movimentos_estoque WHERE id = sqlc.arg('id');

-- name: ArmarioSaldoAntes :one
-- O saldo que o app tinha quando gravou a contagem: a mesma conta de SaldoEstoque,
-- só com o que já estava gravado. Refaz a diferença na repetição do envio.
WITH anteriores AS (
  SELECT m.quantidade, m.motivo, m.ocorrido_em, m.gravado_em
  FROM movimentos_estoque m
  JOIN movimentos_estoque c ON c.remedio_id = m.remedio_id
  WHERE c.id = sqlc.arg('contagem_id')
    AND m.gravado_em < c.gravado_em AND m.ocorrido_em <= c.ocorrido_em
), ultima AS (
  SELECT quantidade, ocorrido_em FROM anteriores
  WHERE motivo = 'contagem'
  ORDER BY ocorrido_em DESC, gravado_em DESC
  LIMIT 1
)
SELECT (coalesce((SELECT quantidade FROM ultima), 0) + coalesce(sum(a.quantidade), 0))::numeric AS saldo
FROM anteriores a
WHERE a.motivo <> 'contagem'
  AND a.ocorrido_em > coalesce((SELECT ocorrido_em FROM ultima), '-infinity');

-- name: ArmarioEmbalagem :one
-- Sem filtro de paciente de propósito, como em ArmarioMovimento.
SELECT sqlc.embed(e), u.nome AS autor_nome
FROM embalagens_abertas e
JOIN usuarios u ON u.id = e.autor_id
WHERE e.id = sqlc.arg('id');

-- name: ArmarioEncerrarAnterior :exec
-- RF-38: a embalagem em uso na hora da abertura termina ali.
UPDATE embalagens_abertas SET encerrada_em = sqlc.arg('aberta_em')
WHERE paciente_id = sqlc.arg('paciente_id') AND remedio_id = sqlc.arg('remedio_id')
  AND aberta_em <= sqlc.arg('aberta_em')
  AND (encerrada_em IS NULL OR encerrada_em > sqlc.arg('aberta_em'));

-- name: ArmarioAbrir :exec
-- A abertura que chega atrasada já nasce encerrada pela seguinte, e não toma o
-- lugar da embalagem em uso.
INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, vence_em, encerrada_em, autor_id)
VALUES (
  sqlc.arg('id'), sqlc.arg('paciente_id'), sqlc.arg('remedio_id'), sqlc.arg('aberta_em'), sqlc.narg('vence_em'),
  (SELECT min(s.aberta_em) FROM embalagens_abertas s
   WHERE s.paciente_id = sqlc.arg('paciente_id') AND s.remedio_id = sqlc.arg('remedio_id')
     AND s.aberta_em > sqlc.arg('aberta_em')),
  sqlc.arg('autor_id'));
