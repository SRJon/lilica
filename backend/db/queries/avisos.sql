-- name: EnfileirarAviso :exec
-- Uma linha por pessoa. O plantão termina em 24 horas mesmo sem `fim` gravado
-- (RF-11), e o de quem perdeu o vínculo não conta. A ordem fixa evita que dois
-- envios do mesmo aviso travem um ao outro na chave única.
WITH ativos AS (
  SELECT m.usuario_id, m.papel
  FROM membros m
  WHERE m.paciente_id = @paciente_id AND m.situacao = 'ativo'
), de_plantao AS (
  SELECT a.usuario_id
  FROM plantoes p
  JOIN ativos a ON a.usuario_id = p.cuidadora_id AND a.papel = 'cuidadora'
  WHERE p.paciente_id = @paciente_id AND p.fim IS NULL
    AND p.inicio > now() - interval '24 hours'
)
INSERT INTO notificacoes (paciente_id, destinatario_id, tipo, chave)
SELECT @paciente_id, a.usuario_id, @tipo::text,
       concat_ws(':', @tipo::text, @paciente_id::uuid, a.usuario_id, @assunto::text)
FROM ativos a
WHERE a.usuario_id <> @exceto::uuid
  AND CASE @publico::text
        WHEN 'todos' THEN true
        WHEN 'responsaveis' THEN a.papel = 'responsavel'
        WHEN 'cuidadoras' THEN a.papel = 'cuidadora'
        WHEN 'responsaveis_e_plantao' THEN
          a.papel = 'responsavel' OR a.usuario_id IN (SELECT usuario_id FROM de_plantao)
        WHEN 'plantao_ou_todas' THEN
          a.usuario_id IN (SELECT usuario_id FROM de_plantao)
          OR (a.papel = 'cuidadora' AND NOT EXISTS (SELECT 1 FROM de_plantao))
        ELSE false
      END
ORDER BY a.usuario_id
ON CONFLICT (chave) DO NOTHING;

-- name: AposentarAvisos :exec
-- Tira do índice da fila o aviso que esgotou as tentativas e o lembrete vencido, os
-- mesmos que ReservarAviso recusa. A linha fica: a `chave` impede o aviso repetido.
UPDATE notificacoes SET proxima_em = 'infinity'
WHERE id IN (
  SELECT n.id FROM notificacoes n
  WHERE n.enviada_em IS NULL AND n.proxima_em <= @ate::timestamptz
    AND (n.tentativas >= @maximo::integer
      OR (n.tipo = 'lembrete_dose' AND n.criada_em <= @lembretes_desde::timestamptz))
  FOR UPDATE SKIP LOCKED
);

-- name: ReservarAviso :one
-- A reserva conta a tentativa e adia a linha antes do envio. Assim o envio
-- ocorre sem trava, e uma queda no meio devolve o aviso quando a reserva acaba.
-- O lembrete velho fica na tabela e nunca sai: a dose já pode ter sido dada.
UPDATE notificacoes SET tentativas = tentativas + 1, proxima_em = @reservado_ate
WHERE id = (
  SELECT n.id FROM notificacoes n
  WHERE n.enviada_em IS NULL AND n.tentativas < @maximo::integer AND n.proxima_em <= @ate::timestamptz
    AND (n.tipo <> 'lembrete_dose' OR n.criada_em > @lembretes_desde::timestamptz)
  ORDER BY n.proxima_em, n.id
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING id, paciente_id, destinatario_id, tipo, tentativas;

-- name: AparelhosDoAviso :many
-- Só aparelho com sessão ativa, de quem ainda tem vínculo com o paciente.
SELECT d.id, d.token
FROM dispositivos d
JOIN sessoes s ON s.id = d.sessao_id
JOIN membros m ON m.usuario_id = d.usuario_id
WHERE d.usuario_id = @usuario_id
  AND s.revogada_em IS NULL AND s.expira_em > @agora::timestamptz
  AND m.paciente_id = @paciente_id AND m.situacao = 'ativo'
ORDER BY d.criado_em DESC, d.id;

-- name: MarcarAvisoEnviado :exec
UPDATE notificacoes SET enviada_em = @enviada_em::timestamptz
WHERE id = @id AND enviada_em IS NULL;

-- name: AdiarAviso :exec
-- `tentativas` identifica a reserva. Quem já a perdeu não altera a de outro.
UPDATE notificacoes SET proxima_em = @proxima_em
WHERE id = @id AND tentativas = @tentativas AND enviada_em IS NULL;

-- name: ApagarAparelhoInvalido :exec
-- O token confere porque o aparelho pode ter trocado de token durante o envio.
DELETE FROM dispositivos WHERE id = @id AND token = @token;

-- name: TravarToken :exec
-- Serializa quem grava o mesmo token, inclusive quando ele ainda não existe.
SELECT pg_advisory_xact_lock(hashtextextended(@token::text, 0));

-- name: SoltarToken :exec
DELETE FROM dispositivos WHERE token = @token AND id <> @id;

-- name: GravarDispositivo :execrows
-- Zero linhas: o id é de outra pessoa com sessão ativa. Quem apresenta o mesmo
-- token está com o aparelho na mão, e por isso assume o id. Sessão encerrada
-- também libera o id: sem isso, quem entra num aparelho usado fica sem push.
INSERT INTO dispositivos (id, usuario_id, sessao_id, token, plataforma)
VALUES (@id, @usuario_id, @sessao_id, @token, @plataforma)
ON CONFLICT (id) DO UPDATE
SET usuario_id = excluded.usuario_id, sessao_id = excluded.sessao_id,
    token = excluded.token, plataforma = excluded.plataforma
WHERE dispositivos.usuario_id = excluded.usuario_id OR dispositivos.token = excluded.token
   OR NOT EXISTS (
     SELECT 1 FROM sessoes s
     WHERE s.id = dispositivos.sessao_id AND s.revogada_em IS NULL AND s.expira_em > now()
   );

-- name: ApagarDispositivo :execrows
DELETE FROM dispositivos WHERE id = @id AND usuario_id = @usuario_id;
