-- +goose Up

-- Convenções:
--   * A única remoção aceita é a dos dados do paciente (RF-14). Quem apaga
--     informa o id na mesma transação, e a variável acaba junto com ela:
--       SELECT set_config('lilica.apagar_paciente', '<id>', true)
--   * A variável libera só DELETE. UPDATE e TRUNCATE são recusados mesmo com ela.
--   * O erro leva o nome da regra em CONSTRAINT, como o de um CHECK, e nunca
--     leva conteúdo da linha.

-- Recusa a operação que disparou o trigger, exceto a remoção liberada.
-- +goose StatementBegin
CREATE FUNCTION recusar_mudanca() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Comparação em texto: depois da transação a variável volta vazia, e o
  -- cast de '' para uuid daria outro erro.
  IF TG_OP = 'DELETE' AND OLD.paciente_id::text = current_setting('lilica.apagar_paciente', true) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% em % não é permitido', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation', CONSTRAINT = TG_TABLE_NAME || '_imutavel';
END
$$;
-- +goose StatementEnd

-- No registro, só a anulação, o conflito e a resolução dele são preenchidos
-- depois, uma vez cada.
-- +goose StatementBegin
CREATE FUNCTION proteger_registro() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- A lista traz o que pode mudar. Coluna nova nasce protegida.
  preenchiveis CONSTANT text[] := '{anulado_em,anulado_por,anulado_motivo,conflito_com,
    conflito_resolucao,conflito_resolvido_por,conflito_resolvido_em}';
BEGIN
  IF to_jsonb(OLD) - preenchiveis IS DISTINCT FROM to_jsonb(NEW) - preenchiveis THEN
    RAISE EXCEPTION 'o conteúdo do registro não aceita alteração'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'registros_imutavel';
  END IF;
  -- `registros_anulacao_completa` e `registros_resolucao_completa` garantem que
  -- os três campos de cada conjunto são preenchidos juntos.
  IF OLD.anulado_em IS NOT NULL AND (OLD.anulado_em, OLD.anulado_por, OLD.anulado_motivo)
      IS DISTINCT FROM (NEW.anulado_em, NEW.anulado_por, NEW.anulado_motivo) THEN
    RAISE EXCEPTION 'o registro já foi anulado'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'registros_anulacao_unica';
  END IF;
  IF OLD.conflito_com IS NOT NULL AND NEW.conflito_com IS DISTINCT FROM OLD.conflito_com THEN
    RAISE EXCEPTION 'o registro já está em conflito'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'registros_conflito_unico';
  END IF;
  IF OLD.conflito_resolucao IS NOT NULL
      AND (OLD.conflito_resolucao, OLD.conflito_resolvido_por, OLD.conflito_resolvido_em)
      IS DISTINCT FROM (NEW.conflito_resolucao, NEW.conflito_resolvido_por, NEW.conflito_resolvido_em) THEN
    RAISE EXCEPTION 'o conflito do registro já foi resolvido'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'registros_resolucao_unica';
  END IF;
  RETURN NULL;
END
$$;
-- +goose StatementEnd

CREATE TRIGGER alteracoes_so_insercao BEFORE UPDATE OR DELETE ON alteracoes
  FOR EACH ROW EXECUTE FUNCTION recusar_mudanca();
CREATE TRIGGER alteracoes_sem_truncate BEFORE TRUNCATE ON alteracoes
  FOR EACH STATEMENT EXECUTE FUNCTION recusar_mudanca();

CREATE TRIGGER movimentos_estoque_so_insercao BEFORE UPDATE OR DELETE ON movimentos_estoque
  FOR EACH ROW EXECUTE FUNCTION recusar_mudanca();
CREATE TRIGGER movimentos_estoque_sem_truncate BEFORE TRUNCATE ON movimentos_estoque
  FOR EACH STATEMENT EXECUTE FUNCTION recusar_mudanca();

-- AFTER: os CHECK da tabela respondem antes, com o nome da regra violada.
CREATE TRIGGER registros_protege_conteudo AFTER UPDATE ON registros
  FOR EACH ROW EXECUTE FUNCTION proteger_registro();
CREATE TRIGGER registros_sem_remocao BEFORE DELETE ON registros
  FOR EACH ROW EXECUTE FUNCTION recusar_mudanca();
CREATE TRIGGER registros_sem_truncate BEFORE TRUNCATE ON registros
  FOR EACH STATEMENT EXECUTE FUNCTION recusar_mudanca();
