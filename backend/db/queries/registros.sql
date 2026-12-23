-- name: RegistroInserir :one
-- RF-07: o mesmo id não grava duas vezes. Sem linha devolvida, o id já existe.
INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, texto, dados, importante)
VALUES (@id, @paciente_id, @tipo, @autor_id, @ocorrido_em, @dia, @texto, @dados, @importante)
ON CONFLICT (id) DO NOTHING
RETURNING id;

-- name: RegistroRepetido :one
-- RF-07: diz se o envio é o mesmo que gravou este id. A comparação mora no banco
-- porque o `jsonb` ignora a ordem das chaves, e o `timestamptz`, os nanossegundos.
SELECT EXISTS (
  SELECT 1 FROM registros
  WHERE id = @id AND paciente_id = @paciente_id AND autor_id = @autor_id
    AND tipo = @tipo AND ocorrido_em = @ocorrido_em AND dados = @dados
    AND texto = @texto AND importante = @importante);

-- name: RegistroPorId :one
SELECT * FROM registros
WHERE id = @id;
