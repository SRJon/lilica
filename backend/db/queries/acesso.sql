-- name: VinculoAtivo :one
SELECT m.papel, p.fuso
FROM membros m
JOIN pacientes p ON p.id = m.paciente_id
WHERE m.paciente_id = @paciente_id AND m.usuario_id = @usuario_id AND m.situacao = 'ativo';
