-- RF-14: exportar e apagar os dados de um paciente.
--
-- A linha sai como o banco guarda, então coluna nova entra no arquivo sozinha.
-- As exceções ficam escritas aqui: o hash do convite não sai, e o decimal sai
-- em texto, com `trim_scale` para `0.500` virar `0.5` como no resto da API.

-- name: DadosUsarUTC :exec
SELECT set_config('TimeZone', 'UTC', true);

-- name: DadosExportarMovimentos :many
SELECT (to_jsonb(t) || jsonb_build_object('quantidade', trim_scale(t.quantidade)::text))::jsonb AS linha
FROM movimentos_estoque t WHERE t.paciente_id = $1
ORDER BY t.ocorrido_em, t.id;

-- name: DadosExportarRegistros :many
SELECT (to_jsonb(t) || jsonb_build_object('quantidade', trim_scale(t.quantidade)::text))::jsonb AS linha
FROM registros t WHERE t.paciente_id = $1
ORDER BY t.ocorrido_em, t.id;

-- name: DadosExportarEmbalagens :many
SELECT (to_jsonb(t))::jsonb AS linha
FROM embalagens_abertas t WHERE t.paciente_id = $1
ORDER BY t.aberta_em, t.id;

-- name: DadosExportarAlteracoes :many
SELECT (to_jsonb(t))::jsonb AS linha
FROM alteracoes t WHERE t.paciente_id = $1
ORDER BY t.criada_em, t.id;

-- name: DadosExportarReposicoes :many
SELECT (to_jsonb(t))::jsonb AS linha
FROM reposicoes t WHERE t.paciente_id = $1
ORDER BY t.criada_em, t.id;

-- name: DadosExportarPlantoes :many
SELECT (to_jsonb(t))::jsonb AS linha
FROM plantoes t WHERE t.paciente_id = $1
ORDER BY t.inicio, t.id;

-- O aviso fora da fila tem `proxima_em` infinita, que não é instante RFC 3339. Sai nula.
-- name: DadosExportarNotificacoes :many
SELECT (to_jsonb(t) || jsonb_build_object('proxima_em', nullif(t.proxima_em, 'infinity')))::jsonb AS linha
FROM notificacoes t WHERE t.paciente_id = $1
ORDER BY t.criada_em, t.id;

-- name: DadosExportarConvites :many
SELECT (to_jsonb(t) - 'codigo_hash')::jsonb AS linha
FROM convites t WHERE t.paciente_id = $1
ORDER BY t.criado_em, t.id;

-- name: DadosExportarPrescricoes :many
SELECT (to_jsonb(t) || jsonb_build_object('quantidade', trim_scale(t.quantidade)::text, 'referencia_dia', trim_scale(t.referencia_dia)::text))::jsonb AS linha
FROM prescricoes t WHERE t.paciente_id = $1
ORDER BY t.criada_em, t.id;

-- name: DadosExportarParadas :many
SELECT (to_jsonb(t))::jsonb AS linha
FROM paradas t WHERE t.paciente_id = $1
ORDER BY t.parado_em, t.id;

-- name: DadosExportarRemedios :many
SELECT (to_jsonb(t) || jsonb_build_object('rendimento', trim_scale(t.rendimento)::text))::jsonb AS linha
FROM remedios t WHERE t.paciente_id = $1
ORDER BY t.criado_em, t.id;

-- O nome vai aqui porque as outras tabelas trazem só o id do autor. Quem saiu da
-- equipe continua na tabela. O telefone fica fora do arquivo.
-- name: DadosExportarMembros :many
SELECT (to_jsonb(t) || jsonb_build_object('nome', u.nome))::jsonb AS linha
FROM membros t JOIN usuarios u ON u.id = t.usuario_id
WHERE t.paciente_id = $1
ORDER BY t.criado_em, t.usuario_id;

-- name: DadosExportarPaciente :many
SELECT (to_jsonb(t))::jsonb AS linha
FROM pacientes t WHERE t.id = $1;

-- A trava segue a ordem das outras transações: remédio e depois paciente. Com o
-- paciente travado, nenhum registro novo entra durante a exclusão.
-- name: DadosTravarRemedios :exec
SELECT id FROM remedios WHERE paciente_id = $1 ORDER BY id FOR UPDATE;

-- name: DadosTravarPaciente :one
SELECT nome FROM pacientes WHERE id = $1 FOR UPDATE;

-- Libera, só nesta transação, o DELETE das tabelas imutáveis deste paciente.
-- name: DadosLiberarExclusao :exec
SELECT set_config('lilica.apagar_paciente', (@paciente_id::uuid)::text, true);

-- name: DadosApagarMovimentos :exec
DELETE FROM movimentos_estoque WHERE paciente_id = $1;

-- name: DadosApagarRegistros :exec
DELETE FROM registros WHERE paciente_id = $1;

-- name: DadosApagarEmbalagens :exec
DELETE FROM embalagens_abertas WHERE paciente_id = $1;

-- name: DadosApagarAlteracoes :exec
DELETE FROM alteracoes WHERE paciente_id = $1;

-- name: DadosApagarReposicoes :exec
DELETE FROM reposicoes WHERE paciente_id = $1;

-- name: DadosApagarPlantoes :exec
DELETE FROM plantoes WHERE paciente_id = $1;

-- name: DadosApagarNotificacoes :exec
DELETE FROM notificacoes WHERE paciente_id = $1;

-- name: DadosApagarConvites :exec
DELETE FROM convites WHERE paciente_id = $1;

-- name: DadosApagarPrescricoes :exec
DELETE FROM prescricoes WHERE paciente_id = $1;

-- name: DadosApagarParadas :exec
DELETE FROM paradas WHERE paciente_id = $1;

-- name: DadosApagarRemedios :exec
DELETE FROM remedios WHERE paciente_id = $1;

-- name: DadosApagarMembros :exec
DELETE FROM membros WHERE paciente_id = $1;

-- name: DadosApagarPaciente :exec
DELETE FROM pacientes WHERE id = $1;
