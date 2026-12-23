-- name: ConviteCriar :one
INSERT INTO convites (paciente_id, codigo_hash, tipo, papel, usuario_destino_id, autor_id, criado_em, expira_em)
VALUES (@paciente_id, @codigo_hash, @tipo, sqlc.narg(papel), sqlc.narg(usuario_destino_id), @autor_id, @criado_em, @expira_em)
RETURNING id;

-- name: ConviteDestino :one
SELECT
  EXISTS (SELECT 1 FROM membros m
          WHERE m.paciente_id = @paciente_id AND m.usuario_id = @usuario_id AND m.situacao = 'ativo') AS na_equipe,
  EXISTS (SELECT 1 FROM membros m
          WHERE m.usuario_id = @usuario_id
            AND (m.paciente_id <> @paciente_id OR (m.situacao = 'ativo' AND m.papel = 'responsavel'))) AS protegida;

-- Vem antes do ConviteTravar. Dois links do mesmo destino têm linhas diferentes, e
-- só a conta põe os dois usos em série. O convite de entrada não tem destino.
-- name: ConviteTravarDestino :exec
SELECT u.id FROM usuarios u
WHERE u.id = (SELECT c.usuario_destino_id FROM convites c WHERE c.codigo_hash = $1)
FOR NO KEY UPDATE;

-- Vem antes do ConviteTravar, na ordem de quem apaga o paciente: paciente e depois
-- convite. É a trava que a chave estrangeira de `membros` pediria mais tarde. Ela não
-- espera a remoção de membro nem o plantão, que usam FOR NO KEY UPDATE.
-- name: ConviteTravarPaciente :exec
SELECT p.id FROM pacientes p
WHERE p.id = (SELECT c.paciente_id FROM convites c WHERE c.codigo_hash = $1)
FOR KEY SHARE;

-- Quem usa o convite trava a linha antes de ler a situação. Assim o segundo uso
-- simultâneo espera o primeiro e já lê `usado`.
-- name: ConviteTravar :exec
SELECT id FROM convites WHERE codigo_hash = $1 FOR UPDATE;

-- O link perde o valor junto com a autoridade de quem gerou: autor que deixou de
-- ser responsável, destino que saiu da equipe, que virou responsável ou que
-- tem vínculo com outra família. A senha nova abriria também os dados dela, e o
-- vínculo removido conta, porque a outra família pode reativar a pessoa.
-- Redefinir uma vez derruba os outros links do mesmo destino.
-- name: ConviteLer :one
SELECT c.id, c.paciente_id, c.tipo, c.papel, c.usuario_destino_id,
  (CASE
    WHEN c.usado_em IS NOT NULL THEN 'usado'
    WHEN c.expira_em <= @agora::timestamptz THEN 'vencido'
    WHEN NOT EXISTS (
      SELECT 1 FROM membros m
      WHERE m.paciente_id = c.paciente_id AND m.usuario_id = c.autor_id
        AND m.situacao = 'ativo' AND m.papel = 'responsavel') THEN 'vencido'
    WHEN c.tipo = 'redefinicao' AND NOT EXISTS (
      SELECT 1 FROM membros m
      WHERE m.paciente_id = c.paciente_id AND m.usuario_id = c.usuario_destino_id
        AND m.situacao = 'ativo') THEN 'vencido'
    WHEN c.tipo = 'redefinicao' AND EXISTS (
      SELECT 1 FROM membros m
      WHERE m.usuario_id = c.usuario_destino_id
        AND (m.paciente_id <> c.paciente_id OR (m.situacao = 'ativo' AND m.papel = 'responsavel'))) THEN 'vencido'
    WHEN c.tipo = 'redefinicao' AND EXISTS (
      SELECT 1 FROM convites o
      WHERE o.usuario_destino_id = c.usuario_destino_id AND o.usado_em >= c.criado_em) THEN 'vencido'
    ELSE 'valido'
  END)::text AS situacao
FROM convites c
WHERE c.codigo_hash = @codigo_hash;

-- name: ConviteMarcarUsado :exec
UPDATE convites SET usado_em = @agora::timestamptz WHERE id = @id;

-- Sem linha de volta, o telefone já tem conta. A conta existente fica igual.
-- name: ConviteCriarUsuario :one
INSERT INTO usuarios (nome, telefone, senha_hash, termo_aceito_em)
VALUES (@nome, @telefone, @senha_hash, @termo_aceito_em)
ON CONFLICT (telefone) DO NOTHING
RETURNING id;

-- name: ConviteCriarMembro :exec
INSERT INTO membros (paciente_id, usuario_id, papel)
VALUES (@paciente_id, @usuario_id, @papel);

-- name: ConviteTrocarSenha :exec
UPDATE usuarios SET senha_hash = @senha_hash WHERE id = @id;
