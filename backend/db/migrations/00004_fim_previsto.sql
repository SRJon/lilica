-- +goose Up

-- O último dia que a pessoa informou. `fim` é a vigência de fato, e a troca o antecipa.
-- Sem esta coluna, voltar à prescrição anterior viraria uso contínuo.
ALTER TABLE prescricoes ADD COLUMN fim_previsto date;
