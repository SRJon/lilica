package banco_test

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SRJon/lilica/backend/internal/banco"
)

// historico é um cenário com uma linha em cada tabela protegida.
type historico struct {
	cenario
	registro uuid.UUID
}

func novoHistorico(t *testing.T) historico {
	t.Helper()
	return historicoEm(t, novoCenario(t))
}

func historicoEm(t *testing.T, c cenario) historico {
	t.Helper()
	h := historico{cenario: c, registro: uuid.New()}
	if err := h.dose(h.registro, "dada", nil); err != nil {
		t.Fatal(err)
	}
	h.deveEntrar(t, `INSERT INTO movimentos_estoque
		(id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, autor_id)
		VALUES (gen_random_uuid(), $1, $2, -1, 'dose', $3, $4, $5)`,
		h.Paciente, h.remedio, h.registro, oitoHoras, h.Cuidadoras[0])
	h.deveEntrar(t, `INSERT INTO alteracoes (paciente_id, remedio_id, autor_id, motivo, item_tipo, item_id, valor_novo)
		VALUES ($1, $2, $3, 'cadastro', 'remedio', $2, '{}')`, h.Paciente, h.remedio, h.Responsavel)
	return h
}

// apagar remove, numa transação, as linhas de h com a variável em `liberado`.
func (h historico) apagar(liberado uuid.UUID, tabelas ...string) error {
	ctx := context.Background()
	return banco.EmTransacao(ctx, h.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('lilica.apagar_paciente', $1, true)`, liberado.String()); err != nil {
			return err
		}
		for _, tabela := range tabelas {
			if _, err := tx.Exec(ctx, `DELETE FROM `+tabela+` WHERE paciente_id = $1`, h.Paciente); err != nil {
				return err
			}
		}
		return nil
	})
}

func (h historico) total(t *testing.T, tabela string) int {
	t.Helper()
	var total int
	err := h.pool.QueryRow(context.Background(), `SELECT count(*) FROM `+tabela+` WHERE paciente_id = $1`, h.Paciente).Scan(&total)
	if err != nil {
		t.Fatal(err)
	}
	return total
}

// RF-35
func TestAlteracaoImutavel(t *testing.T) {
	h := novoHistorico(t)
	deveViolar(t, h.executar(`UPDATE alteracoes SET motivo = 'outro'`), "alteracoes_imutavel")
	deveViolar(t, h.executar(`DELETE FROM alteracoes`), "alteracoes_imutavel")
	deveViolar(t, h.executar(`TRUNCATE alteracoes`), "alteracoes_imutavel")
}

// O PostgreSQL escolhe qual tabela da cascata responde primeiro, então o teste
// confere só o código do erro.
func TestTruncateEmCascata(t *testing.T) {
	h := novoHistorico(t)
	var pg *pgconn.PgError
	if err := h.executar(`TRUNCATE pacientes CASCADE`); !errors.As(err, &pg) || pg.Code != "23001" {
		t.Fatalf("erro = %v, esperado restrict_violation", err)
	}
}

func TestMovimentoImutavel(t *testing.T) {
	h := novoHistorico(t)
	deveViolar(t, h.executar(`UPDATE movimentos_estoque SET quantidade = -2`), "movimentos_estoque_imutavel")
	deveViolar(t, h.executar(`DELETE FROM movimentos_estoque`), "movimentos_estoque_imutavel")
	deveViolar(t, h.executar(`TRUNCATE movimentos_estoque`), "movimentos_estoque_imutavel")
}

func TestRegistroImutavel(t *testing.T) {
	h := novoHistorico(t)
	for _, caso := range []struct{ nome, sql string }{
		{"dados", `UPDATE registros SET dados = '{"texto":"outro"}'`},
		{"autor", `UPDATE registros SET autor_id = (SELECT id FROM usuarios WHERE nome = 'Cuidadora Dois')`},
		{"hora do fato", `UPDATE registros SET ocorrido_em = ocorrido_em + interval '1 microsecond'`},
		{"quantidade", `UPDATE registros SET quantidade = 2`},
		{"junto da anulação", `UPDATE registros SET dados = '{"texto":"outro"}',
			anulado_em = now(), anulado_por = autor_id, anulado_motivo = 'engano'`},
	} {
		t.Run(caso.nome, func(t *testing.T) { deveViolar(t, h.executar(caso.sql), "registros_imutavel") })
	}

	// Sem movimento, a chave estrangeira não barra o DELETE antes da trava.
	solto := uuid.New()
	if err := h.dose(solto, "recusada", nil); err != nil {
		t.Fatal(err)
	}
	deveViolar(t, h.executar(`DELETE FROM registros WHERE id = $1`, solto), "registros_imutavel")
	deveViolar(t, h.executar(`TRUNCATE registros, movimentos_estoque`), "registros_imutavel")
}

// RF-04: depois da anulação, nenhum dos três campos muda, nem sozinho.
func TestRegistroAnula(t *testing.T) {
	h := novoHistorico(t)
	h.deveEntrar(t, `UPDATE registros SET anulado_em = now(), anulado_por = $2, anulado_motivo = 'engano' WHERE id = $1`,
		h.registro, h.Responsavel)
	h.deveRecusarCada(t, h.registro, "registros_anulacao_unica",
		`anulado_em = anulado_em + interval '1 second'`,
		`anulado_por = autor_id`,
		`anulado_motivo = 'outro motivo'`,
		`anulado_em = NULL, anulado_por = NULL, anulado_motivo = NULL`)
}

// deveRecusarCada aplica uma alteração por vez no registro.
func (h historico) deveRecusarCada(t *testing.T, id uuid.UUID, regra string, alteracoes ...string) {
	t.Helper()
	for _, alteracao := range alteracoes {
		t.Run(alteracao, func(t *testing.T) {
			deveViolar(t, h.executar(`UPDATE registros SET `+alteracao+` WHERE id = $1`, id), regra)
		})
	}
}

// RF-05 e RF-20: a recusa que chegou antes entra em conflito depois de gravada,
// e a resolução vem em outra transação.
func TestRegistroConflito(t *testing.T) {
	h := novoHistorico(t)
	recusa, outra := uuid.New(), uuid.New()
	for _, id := range []uuid.UUID{recusa, outra} {
		if err := h.dose(id, "recusada", nil); err != nil {
			t.Fatal(err)
		}
	}
	const conflitar = `UPDATE registros SET conflito_com = $2 WHERE id = $1`
	h.deveEntrar(t, conflitar, recusa, h.registro)
	deveViolar(t, h.executar(conflitar, recusa, outra), "registros_conflito_unico")
	deveViolar(t, h.executar(conflitar, recusa, nil), "registros_conflito_unico")

	h.deveEntrar(t, `UPDATE registros SET conflito_resolucao = 'mesma_dose', conflito_resolvido_por = $2,
		conflito_resolvido_em = now() WHERE id = $1`, recusa, h.Responsavel)
	h.deveRecusarCada(t, recusa, "registros_resolucao_unica",
		`conflito_resolucao = 'dose_a_mais'`,
		`conflito_resolvido_por = autor_id`,
		`conflito_resolvido_em = conflito_resolvido_em + interval '1 second'`,
		`conflito_resolucao = NULL, conflito_resolvido_por = NULL, conflito_resolvido_em = NULL`)
}

// RF-35: a exceção é a remoção dos dados do paciente, e só dentro da transação.
func TestApagarPacienteLibera(t *testing.T) {
	h := novoHistorico(t)
	vizinho := historicoEm(t, cenarioEm(t, h.pool))
	// Um relato em conflito prova que a referência à própria tabela não impede.
	if err := h.dose(uuid.New(), "dada", &h.registro); err != nil {
		t.Fatal(err)
	}
	protegidas := []string{"movimentos_estoque", "registros", "alteracoes"}
	if err := h.apagar(h.Paciente, protegidas...); err != nil {
		t.Fatalf("apagar com a variável do paciente: %v", err)
	}
	for _, tabela := range protegidas {
		if total := h.total(t, tabela); total != 0 {
			t.Errorf("%s ainda tem %d linhas do paciente", tabela, total)
		}
		if total := vizinho.total(t, tabela); total != 1 {
			t.Errorf("%s do outro paciente tem %d linhas, esperada 1", tabela, total)
		}
	}
}

// A variável não passa para a transação seguinte da mesma conexão, e não
// libera alteração nem TRUNCATE.
func TestApagarPacienteSoRemove(t *testing.T) {
	h := novoHistorico(t)
	ctx := context.Background()
	conexao, err := h.pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conexao.Release()
	comVariavel := func(sql string) error {
		return pgx.BeginFunc(ctx, conexao, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SELECT set_config('lilica.apagar_paciente', $1, true)`, h.Paciente.String()); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, sql)
			return err
		})
	}
	deveViolar(t, comVariavel(`UPDATE alteracoes SET motivo = 'outro'`), "alteracoes_imutavel")
	deveViolar(t, comVariavel(`UPDATE registros SET dados = '{"texto":"outro"}'`), "registros_imutavel")
	deveViolar(t, comVariavel(`TRUNCATE alteracoes`), "alteracoes_imutavel")
	if err := comVariavel(`SELECT 1`); err != nil {
		t.Fatal(err)
	}
	_, err = conexao.Exec(ctx, `DELETE FROM alteracoes`)
	deveViolar(t, err, "alteracoes_imutavel")
}

func TestApagarOutroPaciente(t *testing.T) {
	h := novoHistorico(t)
	outro := cenarioEm(t, h.pool)
	// Cada tabela na sua transação: a primeira falha esconderia as outras.
	deveViolar(t, h.apagar(outro.Paciente, "movimentos_estoque"), "movimentos_estoque_imutavel")
	deveViolar(t, h.apagar(outro.Paciente, "alteracoes"), "alteracoes_imutavel")
	if err := h.apagar(h.Paciente, "movimentos_estoque"); err != nil {
		t.Fatal(err)
	}
	deveViolar(t, h.apagar(outro.Paciente, "registros"), "registros_imutavel")
}
