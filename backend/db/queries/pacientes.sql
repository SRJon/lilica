-- name: PacienteLer :one
SELECT id, nome, nascimento, alergias, fuso, hora_resumo
FROM pacientes
WHERE id = @paciente_id;

-- O corpo substitui todos os campos, então o UPDATE nunca lê o valor antigo.
-- name: PacienteAlterar :one
UPDATE pacientes
SET nome = @nome,
    nascimento = @nascimento,
    alergias = @alergias,
    fuso = @fuso,
    hora_resumo = @hora_resumo
WHERE id = @paciente_id
RETURNING id, nome, nascimento, alergias, fuso, hora_resumo;
