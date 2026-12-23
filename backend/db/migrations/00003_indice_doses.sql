-- +goose Up

-- As doses de um dia saem pelo horário previsto. Sem este índice, a consulta lê todo
-- o histórico do paciente, e o agendador a repete a cada minuto.
CREATE INDEX registros_doses_previstas ON registros (paciente_id, prevista_para) WHERE tipo = 'dose';
