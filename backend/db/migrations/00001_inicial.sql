-- +goose Up

-- Convenções:
--   * Item de paciente entra por chave composta com `paciente_id`. Assim o banco
--     recusa um item de outro paciente, mesmo se a consulta esquecer o filtro.
--   * Id sem DEFAULT vem do cliente ou do código. Um id gerado aqui esconderia
--     o envio sem id, e a repetição duplicaria o registro.
--   * Hora do dia é texto `HH:MM`, no fuso do paciente.
--   * Não há ON DELETE: só a exclusão do paciente apaga, tabela por tabela.

-- Recusa hora fora de `HH:MM`, hora nula e hora repetida. CHECK não aceita
-- subconsulta, por isso a função.
CREATE FUNCTION horarios_validos(horarios text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT count(*) = count(DISTINCT h)
     AND coalesce(bool_and(h ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'), true)
  FROM unnest(horarios) AS h
$$;

CREATE TABLE usuarios (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome            text NOT NULL CONSTRAINT usuarios_nome_preenchido CHECK (btrim(nome) <> ''),
  telefone        text NOT NULL
                  CONSTRAINT usuarios_telefone_unico UNIQUE
                  CONSTRAINT usuarios_telefone_e164 CHECK (telefone ~ '^\+[1-9][0-9]{7,14}$'),
  senha_hash      text NOT NULL,
  termo_aceito_em timestamptz,
  criado_em       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id  uuid NOT NULL REFERENCES usuarios (id),
  token_hash  bytea NOT NULL CONSTRAINT sessoes_token_unico UNIQUE,
  aparelho    text NOT NULL DEFAULT '',
  criada_em   timestamptz NOT NULL DEFAULT now(),
  expira_em   timestamptz NOT NULL,
  revogada_em timestamptz
);
CREATE INDEX sessoes_por_usuario ON sessoes (usuario_id);

CREATE TABLE dispositivos (
  id         uuid PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuarios (id),
  -- O aparelho só recebe aviso com a sessão ativa: quem sai ou perde o acesso
  -- para de receber, mesmo que o app não consiga apagar o token.
  sessao_id  uuid NOT NULL REFERENCES sessoes (id),
  token      text NOT NULL CONSTRAINT dispositivos_token_unico UNIQUE,
  plataforma text NOT NULL CONSTRAINT dispositivos_plataforma_valida CHECK (plataforma IN ('android', 'web')),
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dispositivos_por_usuario ON dispositivos (usuario_id);

CREATE TABLE pacientes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome        text NOT NULL CONSTRAINT pacientes_nome_preenchido CHECK (btrim(nome) <> ''),
  nascimento  date,
  alergias    text NOT NULL DEFAULT '',
  fuso        text NOT NULL DEFAULT 'America/Sao_Paulo',
  hora_resumo text NOT NULL DEFAULT '20:00'
              CONSTRAINT pacientes_hora_resumo_valida CHECK (horarios_validos(ARRAY[hora_resumo])),
  criado_em   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE membros (
  paciente_id uuid NOT NULL REFERENCES pacientes (id),
  usuario_id  uuid NOT NULL REFERENCES usuarios (id),
  papel       text NOT NULL CONSTRAINT membros_papel_valido CHECK (papel IN ('responsavel', 'cuidadora')),
  situacao    text NOT NULL DEFAULT 'ativo'
              CONSTRAINT membros_situacao_valida CHECK (situacao IN ('ativo', 'removido')),
  criado_em   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membros_um_por_par PRIMARY KEY (paciente_id, usuario_id)
);
CREATE INDEX membros_por_usuario ON membros (usuario_id);

CREATE TABLE convites (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id        uuid NOT NULL REFERENCES pacientes (id),
  codigo_hash        bytea NOT NULL CONSTRAINT convites_codigo_unico UNIQUE,
  tipo               text NOT NULL CONSTRAINT convites_tipo_valido CHECK (tipo IN ('entrada', 'redefinicao')),
  papel              text CONSTRAINT convites_papel_valido CHECK (papel IN ('responsavel', 'cuidadora')),
  usuario_destino_id uuid REFERENCES usuarios (id),
  autor_id           uuid NOT NULL REFERENCES usuarios (id),
  criado_em          timestamptz NOT NULL DEFAULT now(),
  expira_em          timestamptz NOT NULL,
  usado_em           timestamptz,
  -- Entrada com destino, ou redefinição sem ele, tomaria conta alheia (RF-26).
  CONSTRAINT convites_destino_por_tipo CHECK ((tipo = 'redefinicao') = (usuario_destino_id IS NOT NULL)),
  CONSTRAINT convites_entrada_exige_papel CHECK (tipo <> 'entrada' OR papel IS NOT NULL)
);
CREATE INDEX convites_por_paciente ON convites (paciente_id);

CREATE TABLE remedios (
  id                   uuid PRIMARY KEY,
  paciente_id          uuid NOT NULL REFERENCES pacientes (id),
  nome                 text NOT NULL CONSTRAINT remedios_nome_preenchido CHECK (btrim(nome) <> ''),
  unidade              text NOT NULL
                       CONSTRAINT remedios_unidade_valida CHECK (unidade IN ('comprimido', 'gota', 'ml', 'ui')),
  -- `injetavel` obriga o local da aplicação na dose (RF-37).
  via                  text NOT NULL CONSTRAINT remedios_via_valida CHECK (via IN (
                         'oral', 'sublingual', 'injetavel', 'topica', 'ocular',
                         'nasal', 'otologica', 'inalatoria', 'retal', 'outra')),
  -- Quantas unidades vêm em uma embalagem.
  rendimento           numeric(12,3) NOT NULL CONSTRAINT remedios_rendimento_positivo CHECK (rendimento > 0),
  validade_aberto_dias integer CONSTRAINT remedios_validade_positiva CHECK (validade_aberto_dias > 0),
  exige_receita        boolean NOT NULL,
  -- O prazo padrão depende da receita (RF-09), então quem cadastra decide.
  prazo_aviso_dias     integer NOT NULL CONSTRAINT remedios_prazo_positivo CHECK (prazo_aviso_dias > 0),
  saldo_minimo_doses   integer CONSTRAINT remedios_saldo_minimo_valido CHECK (saldo_minimo_doses >= 0),
  criado_em            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT remedios_chave_do_paciente UNIQUE (paciente_id, id)
);

CREATE TABLE prescricoes (
  id                    uuid PRIMARY KEY,
  paciente_id           uuid NOT NULL REFERENCES pacientes (id),
  remedio_id            uuid NOT NULL,
  serie_id              uuid NOT NULL,
  tipo                  text NOT NULL
                        CONSTRAINT prescricoes_tipo_valido CHECK (tipo IN ('fixa', 'variavel', 'se_necessario')),
  quantidade            numeric(12,3) CONSTRAINT prescricoes_quantidade_positiva CHECK (quantidade > 0),
  horarios              text[] NOT NULL DEFAULT '{}'
                        CONSTRAINT prescricoes_horarios_validos CHECK (horarios_validos(horarios)),
  -- Nulo mantém `horarios` no primeiro dia. Lista vazia deixa esse dia sem dose.
  horarios_primeiro_dia text[],
  -- Domingo é 0 e sábado é 6, como em `time.Weekday`.
  dias_semana           smallint[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
  inicio                date NOT NULL,
  -- Último dia com dose. Fica antes de `inicio` quando a prescrição que
  -- começaria amanhã é trocada hoje, por isso não há CHECK entre os dois.
  fim                   date,
  -- Instante da troca com `comecar_agora`.
  encerrada_em          timestamptz,
  substituida_por       uuid,
  intervalo_minimo_min  integer CONSTRAINT prescricoes_intervalo_positivo CHECK (intervalo_minimo_min > 0),
  maximo_dia            integer CONSTRAINT prescricoes_maximo_positivo CHECK (maximo_dia > 0),
  orientacao            text NOT NULL DEFAULT '',
  referencia_dia        numeric(12,3) CONSTRAINT prescricoes_referencia_positiva CHECK (referencia_dia > 0),
  autor_id              uuid NOT NULL REFERENCES usuarios (id),
  criada_em             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT prescricoes_chave_do_remedio UNIQUE (paciente_id, remedio_id, id),
  CONSTRAINT prescricoes_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id),
  -- Adiada até o COMMIT. A troca grava `substituida_por` na antiga e só depois
  -- insere a nova, porque o índice `prescricoes_uma_sem_substituta` não espera.
  CONSTRAINT prescricoes_substituta_do_remedio
    FOREIGN KEY (paciente_id, remedio_id, substituida_por) REFERENCES prescricoes (paciente_id, remedio_id, id)
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT prescricoes_substituta_e_outra CHECK (substituida_por <> id),
  CONSTRAINT prescricoes_primeiro_dia_contido
    CHECK (horarios_validos(horarios_primeiro_dia) AND horarios_primeiro_dia <@ horarios),
  -- A soma conta os dias distintos de 0 a 6. Dia repetido ou fora da faixa não fecha.
  CONSTRAINT prescricoes_dias_semana_validos CHECK (
    dias_semana <@ '{0,1,2,3,4,5,6}'::smallint[]
    AND cardinality(dias_semana) > 0
    AND cardinality(dias_semana) =
      (0 = ANY (dias_semana))::int + (1 = ANY (dias_semana))::int + (2 = ANY (dias_semana))::int
      + (3 = ANY (dias_semana))::int + (4 = ANY (dias_semana))::int + (5 = ANY (dias_semana))::int
      + (6 = ANY (dias_semana))::int),
  -- Dose variável fica sem `quantidade`: o app nunca sugere dose (RF-36).
  CONSTRAINT prescricoes_campos_do_tipo CHECK (CASE tipo
    WHEN 'fixa' THEN quantidade IS NOT NULL AND cardinality(horarios) > 0
    WHEN 'variavel' THEN quantidade IS NULL AND referencia_dia IS NOT NULL AND cardinality(horarios) > 0
    WHEN 'se_necessario' THEN quantidade IS NOT NULL AND cardinality(horarios) = 0
      AND intervalo_minimo_min IS NOT NULL AND maximo_dia IS NOT NULL
    ELSE true END)
);
CREATE UNIQUE INDEX prescricoes_uma_sem_substituta ON prescricoes (serie_id) WHERE substituida_por IS NULL;

CREATE TABLE registros (
  id                 uuid PRIMARY KEY,
  paciente_id        uuid NOT NULL REFERENCES pacientes (id),
  tipo               text NOT NULL CONSTRAINT registros_tipo_valido CHECK (tipo IN (
                       'dose', 'refeicao', 'diario', 'liquido', 'sinal_vital',
                       'higiene', 'evacuacao', 'sono', 'ocorrencia')),
  autor_id           uuid NOT NULL REFERENCES usuarios (id),
  ocorrido_em        timestamptz NOT NULL,
  gravado_em         timestamptz NOT NULL DEFAULT now(),
  -- Dia no fuso do paciente. Fica gravado porque o fuso pode ser alterado depois.
  dia                date NOT NULL,
  -- O relato livre, e o motivo da dose recusada ou não dada.
  texto              text NOT NULL DEFAULT '',
  motivo             text NOT NULL DEFAULT '',
  dados              jsonb NOT NULL DEFAULT '{}'
                     CONSTRAINT registros_dados_objeto CHECK (jsonb_typeof(dados) = 'object'),
  importante         boolean NOT NULL DEFAULT false,
  remedio_id         uuid,
  prescricao_id      uuid,
  -- Nula na dose só se necessário.
  prevista_para      timestamptz,
  resultado          text
                     CONSTRAINT registros_resultado_valido CHECK (resultado IN ('dada', 'recusada', 'nao_dada')),
  quantidade         numeric(12,3) CONSTRAINT registros_quantidade_positiva CHECK (quantidade > 0),
  local_aplicacao    text,
  fora_do_limite     boolean NOT NULL DEFAULT false,
  conflito_com       uuid,
  -- `dose_anulada`: a dose dada foi anulada, e o conflito com a recusa acabou (RF-05).
  conflito_resolucao text CONSTRAINT registros_resolucao_valida
                     CHECK (conflito_resolucao IN ('dose_a_mais', 'mesma_dose', 'dose_anulada')),
  conflito_resolvido_por uuid REFERENCES usuarios (id),
  conflito_resolvido_em  timestamptz,
  anulado_em         timestamptz,
  anulado_por        uuid REFERENCES usuarios (id),
  anulado_motivo     text,
  CONSTRAINT registros_chave_do_remedio UNIQUE (paciente_id, remedio_id, id),
  CONSTRAINT registros_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id),
  CONSTRAINT registros_prescricao_do_remedio
    FOREIGN KEY (paciente_id, remedio_id, prescricao_id) REFERENCES prescricoes (paciente_id, remedio_id, id),
  CONSTRAINT registros_conflito_do_remedio
    FOREIGN KEY (paciente_id, remedio_id, conflito_com) REFERENCES registros (paciente_id, remedio_id, id),
  CONSTRAINT registros_conflito_com_outro CHECK (conflito_com <> id),
  CONSTRAINT registros_campos_da_dose CHECK (CASE WHEN tipo = 'dose'
    THEN remedio_id IS NOT NULL AND prescricao_id IS NOT NULL AND resultado IS NOT NULL
      AND (resultado <> 'dada' OR quantidade IS NOT NULL)
    ELSE prescricao_id IS NULL AND prevista_para IS NULL AND resultado IS NULL
      AND quantidade IS NULL AND conflito_com IS NULL END),
  CONSTRAINT registros_resolucao_exige_conflito CHECK (conflito_resolucao IS NULL OR conflito_com IS NOT NULL),
  CONSTRAINT registros_resolucao_completa CHECK (
    num_nonnulls(conflito_resolucao, conflito_resolvido_por, conflito_resolvido_em) IN (0, 3)),
  CONSTRAINT registros_anulacao_completa CHECK (
    num_nonnulls(anulado_em, anulado_por, anulado_motivo) IN (0, 3)
    AND btrim(anulado_motivo) <> '')
);
-- RF-05: a última defesa contra a baixa dupla.
CREATE UNIQUE INDEX registros_uma_dose_dada ON registros (prescricao_id, prevista_para)
  WHERE resultado = 'dada' AND anulado_em IS NULL AND conflito_com IS NULL;
CREATE INDEX registros_linha_do_tempo ON registros (paciente_id, ocorrido_em DESC, id DESC);
CREATE INDEX registros_por_dia ON registros (paciente_id, dia);
CREATE INDEX registros_doses_do_remedio ON registros (remedio_id, ocorrido_em DESC) WHERE tipo = 'dose';

CREATE TABLE movimentos_estoque (
  id          uuid PRIMARY KEY,
  paciente_id uuid NOT NULL REFERENCES pacientes (id),
  remedio_id  uuid NOT NULL,
  -- Com sinal: a dose é negativa. A contagem guarda o valor absoluto contado.
  quantidade  numeric(12,3) NOT NULL,
  motivo      text NOT NULL CONSTRAINT movimentos_estoque_motivo_valido
              CHECK (motivo IN ('entrada', 'dose', 'devolucao', 'contagem')),
  registro_id uuid,
  ocorrido_em timestamptz NOT NULL,
  gravado_em  timestamptz NOT NULL DEFAULT now(),
  autor_id    uuid NOT NULL REFERENCES usuarios (id),
  CONSTRAINT movimentos_estoque_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id),
  CONSTRAINT movimentos_estoque_registro_do_remedio
    FOREIGN KEY (paciente_id, remedio_id, registro_id) REFERENCES registros (paciente_id, remedio_id, id),
  CONSTRAINT movimentos_estoque_sinal CHECK (CASE motivo
    WHEN 'dose' THEN quantidade < 0
    WHEN 'contagem' THEN quantidade >= 0
    ELSE quantidade > 0 END),
  CONSTRAINT movimentos_estoque_registro_por_motivo
    CHECK ((motivo IN ('dose', 'devolucao')) = (registro_id IS NOT NULL))
);
-- RF-06: cada registro baixa uma vez e devolve uma vez.
CREATE UNIQUE INDEX movimentos_estoque_um_por_registro ON movimentos_estoque (registro_id, motivo)
  WHERE registro_id IS NOT NULL;
CREATE INDEX movimentos_estoque_do_remedio ON movimentos_estoque (remedio_id, ocorrido_em);

CREATE TABLE embalagens_abertas (
  id           uuid PRIMARY KEY,
  paciente_id  uuid NOT NULL REFERENCES pacientes (id),
  remedio_id   uuid NOT NULL,
  aberta_em    timestamptz NOT NULL,
  -- Nulo quando o remédio não tem validade depois de aberto.
  vence_em     date,
  encerrada_em timestamptz,
  autor_id     uuid NOT NULL REFERENCES usuarios (id),
  CONSTRAINT embalagens_abertas_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id)
);
CREATE UNIQUE INDEX embalagens_abertas_uma_em_uso ON embalagens_abertas (remedio_id) WHERE encerrada_em IS NULL;

CREATE TABLE alteracoes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id  uuid NOT NULL REFERENCES pacientes (id),
  -- O histórico é lido pela ficha do remédio, inclusive o das prescrições.
  remedio_id   uuid NOT NULL,
  autor_id     uuid NOT NULL REFERENCES usuarios (id),
  criada_em    timestamptz NOT NULL DEFAULT now(),
  motivo       text NOT NULL CONSTRAINT alteracoes_motivo_preenchido CHECK (btrim(motivo) <> ''),
  item_tipo    text NOT NULL CONSTRAINT alteracoes_item_valido CHECK (item_tipo IN ('remedio', 'prescricao')),
  item_id      uuid NOT NULL,
  -- Nulo no cadastro.
  valor_antigo jsonb,
  valor_novo   jsonb NOT NULL,
  CONSTRAINT alteracoes_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id)
);
CREATE INDEX alteracoes_do_remedio ON alteracoes (remedio_id, criada_em DESC);

CREATE TABLE reposicoes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id    uuid NOT NULL REFERENCES pacientes (id),
  remedio_id     uuid NOT NULL,
  situacao       text NOT NULL DEFAULT 'aberta' CONSTRAINT reposicoes_situacao_valida
                 CHECK (situacao IN ('aberta', 'receita_solicitada', 'comprada', 'dispensada')),
  -- Quem assumiu a compra, e não o papel `responsavel`.
  responsavel_id uuid REFERENCES usuarios (id),
  criada_em      timestamptz NOT NULL DEFAULT now(),
  situacao_desde timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reposicoes_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id)
);
CREATE UNIQUE INDEX reposicoes_uma_em_curso ON reposicoes (remedio_id)
  WHERE situacao IN ('aberta', 'receita_solicitada');

CREATE TABLE plantoes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id  uuid NOT NULL REFERENCES pacientes (id),
  cuidadora_id uuid NOT NULL REFERENCES usuarios (id),
  inicio       timestamptz NOT NULL,
  fim          timestamptz,
  CONSTRAINT plantoes_fim_depois_do_inicio CHECK (fim >= inicio)
);
CREATE UNIQUE INDEX plantoes_um_aberto ON plantoes (paciente_id) WHERE fim IS NULL;
CREATE INDEX plantoes_por_inicio ON plantoes (paciente_id, inicio DESC);

CREATE TABLE notificacoes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paciente_id     uuid NOT NULL REFERENCES pacientes (id),
  destinatario_id uuid NOT NULL REFERENCES usuarios (id),
  -- A lista fechada mora em `push.Tipo`. Um CHECK aqui faria um tipo novo de
  -- aviso derrubar a transação da dose que o gerou.
  tipo            text NOT NULL,
  canal           text NOT NULL DEFAULT 'push' CONSTRAINT notificacoes_canal_valido CHECK (canal IN ('push')),
  chave           text NOT NULL CONSTRAINT notificacoes_chave_unica UNIQUE,
  tentativas      integer NOT NULL DEFAULT 0,
  criada_em       timestamptz NOT NULL DEFAULT now(),
  enviada_em      timestamptz,
  proxima_em      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notificacoes_pendentes ON notificacoes (proxima_em) WHERE enviada_em IS NULL;

CREATE TABLE catalogo_medicamentos (
  ean        text PRIMARY KEY,
  nome       text NOT NULL,
  substancia text NOT NULL,
  forma      text NOT NULL
);
