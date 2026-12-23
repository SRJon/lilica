-- Usados só pelos comandos do servidor (criar-responsavel e redefinir-senha).

-- Sem linha de volta, o telefone já tem conta. A violação do índice único poria o
-- telefone no log do PostgreSQL.
-- name: ComandoCriarUsuario :one
INSERT INTO usuarios (nome, telefone, senha_hash)
VALUES (@nome, @telefone, @senha_hash)
ON CONFLICT (telefone) DO NOTHING
RETURNING id;

-- name: ComandoCriarPaciente :one
INSERT INTO pacientes (nome)
VALUES (@nome)
RETURNING id;

-- name: ComandoCriarMembro :exec
INSERT INTO membros (paciente_id, usuario_id, papel)
VALUES (@paciente_id, @usuario_id, @papel);

-- name: ComandoRedefinirSenha :one
UPDATE usuarios SET senha_hash = @senha_hash
WHERE telefone = @telefone
RETURNING id;
