-- +goose Up

CREATE TABLE paradas (
  id          uuid PRIMARY KEY,
  paciente_id uuid NOT NULL REFERENCES pacientes (id),
  remedio_id  uuid NOT NULL,
  autor_id    uuid NOT NULL REFERENCES usuarios (id),
  motivo      text NOT NULL CONSTRAINT paradas_motivo_preenchido CHECK (btrim(motivo) <> ''),
  parado_em   timestamptz NOT NULL,
  voltou_em   timestamptz,
  voltou_por  uuid REFERENCES usuarios (id),
  desfeita    boolean NOT NULL DEFAULT false,
  CONSTRAINT paradas_chave_do_remedio UNIQUE (paciente_id, remedio_id, id),
  CONSTRAINT paradas_remedio_do_paciente
    FOREIGN KEY (paciente_id, remedio_id) REFERENCES remedios (paciente_id, id),
  CONSTRAINT paradas_volta_completa
    CHECK (num_nonnulls(voltou_em, voltou_por) IN (0, 2) AND voltou_em > parado_em),
  CONSTRAINT paradas_desfeita_exige_volta CHECK (NOT desfeita OR voltou_em IS NOT NULL)
);
CREATE UNIQUE INDEX paradas_uma_aberta ON paradas (remedio_id) WHERE voltou_em IS NULL;
ALTER TABLE prescricoes
  ADD COLUMN parada_id uuid,
  ADD CONSTRAINT prescricoes_parada_do_remedio
    FOREIGN KEY (paciente_id, remedio_id, parada_id) REFERENCES paradas (paciente_id, remedio_id, id),
  ADD CONSTRAINT prescricoes_parada_encerra CHECK (parada_id IS NULL OR encerrada_em IS NOT NULL);
