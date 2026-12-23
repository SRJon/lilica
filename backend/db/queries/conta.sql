-- name: ContaPorTelefone :one
SELECT id, senha_hash FROM usuarios WHERE telefone = $1;

-- O FOR SHARE espera uma troca de senha em curso. Sem ele, um login com a senha
-- antiga abriria sessão depois de a redefinição encerrar todas.
-- name: TravarSenha :one
SELECT senha_hash FROM usuarios WHERE id = $1 FOR SHARE;

-- name: CriarSessao :exec
INSERT INTO sessoes (usuario_id, token_hash, aparelho, criada_em, expira_em)
VALUES (@usuario_id, @token_hash, @aparelho, @criada_em, @expira_em);

-- name: SessaoValida :one
SELECT s.id AS sessao_id, u.id AS usuario_id, u.nome, u.telefone, u.termo_aceito_em
FROM sessoes s
JOIN usuarios u ON u.id = s.usuario_id
WHERE s.token_hash = @token_hash
  AND s.revogada_em IS NULL
  AND s.expira_em > @agora::timestamptz;

-- name: RevogarSessao :exec
UPDATE sessoes SET revogada_em = now() WHERE id = $1 AND revogada_em IS NULL;

-- name: RevogarSessoesDoUsuario :exec
UPDATE sessoes SET revogada_em = now() WHERE usuario_id = $1 AND revogada_em IS NULL;

-- Repetir o aceite preserva a primeira hora.
-- name: AceitarTermo :exec
UPDATE usuarios SET termo_aceito_em = @agora::timestamptz
WHERE id = @id AND termo_aceito_em IS NULL;

-- name: PacientesDoUsuario :many
SELECT p.id, p.nome, m.papel, p.fuso
FROM membros m
JOIN pacientes p ON p.id = m.paciente_id
WHERE m.usuario_id = $1 AND m.situacao = 'ativo'
ORDER BY p.nome, p.id;
