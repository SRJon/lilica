-- name: TravarRemedio :one
SELECT * FROM remedios
WHERE id = @id AND paciente_id = @paciente_id
FOR UPDATE;

-- name: SaldoEstoque :one
-- RF-27: a última contagem mais os movimentos posteriores a ela. Com `ate`, o
-- saldo é o daquele instante.
WITH ultima AS (
  SELECT quantidade, ocorrido_em
  FROM movimentos_estoque
  WHERE remedio_id = @remedio_id AND motivo = 'contagem'
    AND ocorrido_em <= coalesce(sqlc.narg('ate')::timestamptz, 'infinity')
  ORDER BY ocorrido_em DESC, gravado_em DESC
  LIMIT 1
)
SELECT (coalesce((SELECT quantidade FROM ultima), 0) + coalesce(sum(m.quantidade), 0))::numeric AS saldo
FROM movimentos_estoque m
WHERE m.remedio_id = @remedio_id AND m.motivo <> 'contagem'
  AND m.ocorrido_em <= coalesce(sqlc.narg('ate')::timestamptz, 'infinity')
  AND m.ocorrido_em > coalesce((SELECT ocorrido_em FROM ultima), '-infinity');

-- name: InserirMovimento :exec
-- `now()` é a hora do início da transação, anterior à espera pela trava. O
-- relógio real mantém a ordem de gravação, que desempata contagens da mesma hora.
INSERT INTO movimentos_estoque
  (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, gravado_em, autor_id)
VALUES
  (@id, @paciente_id, @remedio_id, @quantidade, @motivo, @registro_id, @ocorrido_em, clock_timestamp(), @autor_id);

-- name: DevolverDose :exec
-- RF-06: copia a dose com o sinal trocado e a hora original. Registro sem baixa,
-- ou já devolvido, não cria movimento. O relógio real vale como em InserirMovimento.
INSERT INTO movimentos_estoque
  (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, gravado_em, autor_id)
SELECT @id, d.paciente_id, d.remedio_id, -d.quantidade, 'devolucao', d.registro_id, d.ocorrido_em, clock_timestamp(), @autor_id
FROM movimentos_estoque d
WHERE d.registro_id = @registro_id AND d.motivo = 'dose'
ON CONFLICT (registro_id, motivo) WHERE registro_id IS NOT NULL DO NOTHING;

-- name: MovimentosListar :many
-- O saldo depois de cada movimento, pela regra de SaldoEstoque: cada contagem abre um
-- trecho novo. O movimento da mesma hora da contagem vem antes dela, e não entra na conta.
WITH ordenados AS (
  SELECT m.*, row_number() OVER w AS ordem, count(*) FILTER (WHERE m.motivo = 'contagem') OVER w AS trecho
  FROM movimentos_estoque m
  WHERE m.paciente_id = @paciente_id AND m.remedio_id = @remedio_id
  WINDOW w AS (ORDER BY m.ocorrido_em, m.motivo = 'contagem', m.gravado_em, m.id ROWS UNBOUNDED PRECEDING)
), com_saldo AS (
  SELECT o.*, sum(o.quantidade) OVER (PARTITION BY o.trecho ORDER BY o.ordem) AS saldo FROM ordenados o
)
SELECT s.id, s.motivo, s.quantidade, s.saldo::numeric AS saldo, s.ocorrido_em, s.autor_id, u.nome AS autor_nome,
  coalesce(r.conflito_resolucao = 'dose_a_mais', false)::boolean AS dose_a_mais
FROM com_saldo s
JOIN usuarios u ON u.id = s.autor_id
LEFT JOIN registros r ON r.id = s.registro_id
WHERE sqlc.narg('cursor')::uuid IS NULL
   OR s.ordem < (SELECT c.ordem FROM com_saldo c WHERE c.id = sqlc.narg('cursor')::uuid)
ORDER BY s.ordem DESC
LIMIT @limite;

-- name: DosesAConferir :many
-- RF-20: o segundo relato de dose dada que espera resposta. `muda_o_saldo` segue a RF-27:
-- dose anterior à última contagem já está na conta.
SELECT r.id, r.prescricao_id::uuid AS prescricao_id, r.prevista_para::timestamptz AS prevista_para,
  r.quantidade::numeric AS quantidade,
  (r.ocorrido_em > coalesce((SELECT max(m.ocorrido_em) FROM movimentos_estoque m
    WHERE m.remedio_id = r.remedio_id AND m.motivo = 'contagem'), '-infinity'))::boolean AS muda_o_saldo
FROM registros r
WHERE r.paciente_id = @paciente_id AND r.remedio_id = @remedio_id::uuid AND r.tipo = 'dose' AND r.resultado = 'dada'
  AND r.conflito_com IS NOT NULL AND r.conflito_resolucao IS NULL AND r.anulado_em IS NULL
ORDER BY r.ocorrido_em, r.id;
