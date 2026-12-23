-- name: EquipeTravarPaciente :exec
-- É a mesma trava da troca de plantão. Com ela, dois responsáveis que se removem
-- ao mesmo tempo passam um por vez, e um plantão novo não nasce durante a remoção.
SELECT id FROM pacientes WHERE id = @paciente_id FOR NO KEY UPDATE;

-- name: EquipeVinculo :one
SELECT papel, situacao FROM membros
WHERE paciente_id = @paciente_id AND usuario_id = @usuario_id;

-- name: EquipeTemOutroResponsavel :one
SELECT EXISTS (
  SELECT 1 FROM membros
  WHERE paciente_id = @paciente_id AND usuario_id <> @usuario_id
    AND papel = 'responsavel' AND situacao = 'ativo');

-- name: EquipeAlterarSituacao :exec
UPDATE membros SET situacao = @situacao
WHERE paciente_id = @paciente_id AND usuario_id = @usuario_id;

-- name: EquipeMembros :many
-- Ativos antes de removidos, e responsável antes de cuidadora.
SELECT m.usuario_id, u.nome, m.papel, m.situacao
FROM membros m
JOIN usuarios u ON u.id = m.usuario_id
WHERE m.paciente_id = @paciente_id
ORDER BY m.situacao, m.papel DESC, u.nome, u.id;

-- name: EquipeConvites :many
-- Só os links que o ConviteLer diz `valido`. A regra é a mesma, e quem altera uma
-- altera a outra: o TestListaSegueAConsulta compara as duas.
SELECT c.id, c.tipo, c.papel, c.usuario_destino_id, d.nome AS destino_nome, c.expira_em
FROM convites c
LEFT JOIN usuarios d ON d.id = c.usuario_destino_id
WHERE c.paciente_id = @paciente_id
  AND c.usado_em IS NULL
  AND c.expira_em > @agora::timestamptz
  AND EXISTS (
    SELECT 1 FROM membros m
    WHERE m.paciente_id = c.paciente_id AND m.usuario_id = c.autor_id
      AND m.situacao = 'ativo' AND m.papel = 'responsavel')
  AND (c.tipo <> 'redefinicao' OR (
    EXISTS (
      SELECT 1 FROM membros m
      WHERE m.paciente_id = c.paciente_id AND m.usuario_id = c.usuario_destino_id
        AND m.situacao = 'ativo')
    AND NOT EXISTS (
      SELECT 1 FROM membros m
      WHERE m.usuario_id = c.usuario_destino_id
        AND (m.paciente_id <> c.paciente_id OR (m.situacao = 'ativo' AND m.papel = 'responsavel')))
    AND NOT EXISTS (
      SELECT 1 FROM convites o
      WHERE o.usuario_destino_id = c.usuario_destino_id AND o.usado_em >= c.criado_em)))
ORDER BY c.criado_em, c.id;
