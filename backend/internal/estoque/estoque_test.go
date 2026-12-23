package estoque_test

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

// cenario é uma família com um remédio e uma prescrição.
type cenario struct {
	testebanco.FamiliaFicticia
	pool       *pgxpool.Pool
	remedio    uuid.UUID
	prescricao uuid.UUID
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) cenario {
	t.Helper()
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool, remedio: uuid.New(), prescricao: uuid.New()}
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30, false, 10)`, c.remedio, c.Paciente)
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
		VALUES ($1, $2, $3, gen_random_uuid(), 'fixa', 1, '{08:00}', '2026-03-02', $4)`,
		c.prescricao, c.Paciente, c.remedio, c.Responsavel)
	return c
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

// naTransacao falha o teste se fn devolve erro.
func (c cenario) naTransacao(t *testing.T, fn func(context.Context, pgx.Tx) error) {
	t.Helper()
	ctx := context.Background()
	if err := banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error { return fn(ctx, tx) }); err != nil {
		t.Fatal(err)
	}
}

// as devolve um instante do dia do cenário.
func as(hora, minuto int) time.Time {
	return time.Date(2026, time.March, 2, hora, minuto, 0, 0, time.UTC)
}

func dec(s string) decimal.Decimal { return decimal.RequireFromString(s) }

func (c cenario) entrada(t *testing.T, quantidade string, quando time.Time) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		return estoque.Mover(ctx, tx, estoque.Movimento{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio, Quantidade: dec(quantidade),
			Motivo: estoque.Entrada, OcorridoEm: quando, Autor: c.Cuidadoras[0],
		})
	})
}

// registro grava só o relato, sem movimento.
func (c cenario) registro(t *testing.T, resultado, quantidade string, quando time.Time) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO registros
		(id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id, prevista_para, resultado, quantidade)
		VALUES ($1, $2, 'dose', $3, $4, '2026-03-02', $5, $6, $4, $7, $8)`,
		id, c.Paciente, c.Cuidadoras[0], quando, c.remedio, c.prescricao, resultado, dec(quantidade))
	return id
}

// dose grava o relato e a baixa.
func (c cenario) dose(t *testing.T, quantidade string, quando time.Time) uuid.UUID {
	t.Helper()
	registro := c.registro(t, "dada", quantidade, quando)
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		return estoque.Mover(ctx, tx, estoque.Movimento{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio, Quantidade: dec(quantidade).Neg(),
			Motivo: estoque.Dose, Registro: &registro, OcorridoEm: quando, Autor: c.Cuidadoras[0],
		})
	})
	return registro
}

func (c cenario) devolver(t *testing.T, registro uuid.UUID) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		return estoque.Devolver(ctx, tx, registro, c.Responsavel)
	})
}

// contar grava a contagem e confere a diferença devolvida.
func (c cenario) contar(t *testing.T, quantidade string, quando time.Time, diferenca string) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		obtida, err := estoque.Contar(ctx, tx, estoque.Contagem{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio, Quantidade: dec(quantidade),
			OcorridoEm: quando, Autor: c.Cuidadoras[0],
		})
		if err == nil && !obtida.Equal(dec(diferenca)) {
			t.Errorf("diferença = %s, esperada %s", obtida, diferenca)
		}
		return err
	})
}

func (c cenario) conferirSaldo(t *testing.T, esperado string) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		saldo, err := estoque.Saldo(ctx, tx, c.remedio)
		if err == nil && !saldo.Equal(dec(esperado)) {
			t.Errorf("saldo = %s, esperado %s", saldo, esperado)
		}
		return err
	})
}

func (c cenario) devolucoes(t *testing.T) int {
	t.Helper()
	var n int
	err := c.pool.QueryRow(context.Background(),
		`SELECT count(*) FROM movimentos_estoque WHERE remedio_id = $1 AND motivo = 'devolucao'`, c.remedio).Scan(&n)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// RF-06
func TestSaldoSemContagem(t *testing.T) {
	c := novoCenario(t)
	c.conferirSaldo(t, "0")
	c.entrada(t, "30", as(7, 0))
	c.dose(t, "1", as(8, 0))
	c.conferirSaldo(t, "29")
	// O movimento de um remédio não entra no saldo de outro.
	cenarioEm(t, c.pool).conferirSaldo(t, "0")
}

// A dose passa mesmo sem estoque lançado. O app mostra a diferença.
func TestSaldoNegativo(t *testing.T) {
	c := novoCenario(t)
	c.dose(t, "2", as(8, 0))
	c.conferirSaldo(t, "-2")
	c.contar(t, "5", as(10, 0), "7")
	c.conferirSaldo(t, "5")
}

// RF-27
func TestDoseAntesDaContagem(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	c.contar(t, "20", as(10, 0), "-10")
	c.dose(t, "1", as(8, 0))
	c.conferirSaldo(t, "20")
	// Só hora posterior conta: a da própria contagem já está no valor contado.
	c.dose(t, "1", as(10, 0))
	c.conferirSaldo(t, "20")
}

// RF-27
func TestDoseDepoisDaContagem(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	c.contar(t, "20", as(10, 0), "-10")
	c.dose(t, "1", as(11, 0))
	c.conferirSaldo(t, "19")
}

// RF-27: a contagem que chega atrasada se compara com o saldo da hora dela, e
// não derruba uma contagem posterior.
func TestContagemAtrasada(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	c.dose(t, "1", as(11, 0))
	c.contar(t, "28", as(10, 0), "-2")
	c.conferirSaldo(t, "27")
	c.contar(t, "25", as(12, 0), "-2")
	c.contar(t, "29", as(9, 0), "-1")
	c.conferirSaldo(t, "25")
}

// Duas contagens com a mesma hora: vale a gravada por último, seja qual for a
// ordem das linhas na tabela.
func TestContagemNaMesmaHora(t *testing.T) {
	c := novoCenario(t)
	const sql = `INSERT INTO movimentos_estoque
		(id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, gravado_em, autor_id)
		VALUES (gen_random_uuid(), $1, $2, $3, 'contagem', $4, $5, $6)`
	c.executar(t, sql, c.Paciente, c.remedio, dec("9"), as(10, 0), as(10, 2), c.Responsavel)
	c.executar(t, sql, c.Paciente, c.remedio, dec("5"), as(10, 0), as(10, 1), c.Responsavel)
	c.conferirSaldo(t, "9")
}

// A transação que começou antes pode gravar depois, porque esperou a trava. Vale
// a ordem de gravação, e não a do início.
func TestContagemDepoisDaEspera(t *testing.T) {
	c := novoCenario(t)
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		c.contar(t, "9", as(10, 0), "9") // outra transação, que começa depois e grava antes
		_, err := estoque.Contar(ctx, tx, estoque.Contagem{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio, Quantidade: dec("5"),
			OcorridoEm: as(10, 0), Autor: c.Cuidadoras[0],
		})
		return err
	})
	c.conferirSaldo(t, "5")
}

// A diferença usa o valor que o banco guarda, com três casas.
func TestContagemArredonda(t *testing.T) {
	c := novoCenario(t)
	c.contar(t, "1.59375", as(10, 0), "1.594")
	c.conferirSaldo(t, "1.594")
}

// RF-06
func TestDevolucaoHerdaHora(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	registro := c.dose(t, "1.5", as(8, 0))
	c.devolver(t, registro)
	c.conferirSaldo(t, "30")

	var quando time.Time
	var autor uuid.UUID
	err := c.pool.QueryRow(context.Background(),
		`SELECT ocorrido_em, autor_id FROM movimentos_estoque WHERE registro_id = $1 AND motivo = 'devolucao'`, registro).
		Scan(&quando, &autor)
	if err != nil {
		t.Fatal(err)
	}
	if !quando.Equal(as(8, 0)) {
		t.Errorf("ocorrido_em = %v, esperado o da dose", quando)
	}
	if autor != c.Responsavel {
		t.Errorf("autor = %v, esperado quem anulou", autor)
	}
}

// RF-06
func TestDevolucaoAntesDaContagem(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	registro := c.dose(t, "1", as(8, 0))
	c.contar(t, "20", as(10, 0), "-9")
	c.devolver(t, registro)
	c.conferirSaldo(t, "20")
}

// RF-06
func TestDevolverDuasVezes(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	registro := c.dose(t, "1", as(8, 0))
	c.devolver(t, registro)
	c.devolver(t, registro)
	if n := c.devolucoes(t); n != 1 {
		t.Errorf("devoluções = %d, esperada 1", n)
	}
	c.conferirSaldo(t, "30")
}

// RF-06: relato que não baixou não devolve.
func TestDevolverSemBaixa(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	c.devolver(t, c.registro(t, "recusada", "1", as(8, 0)))
	if n := c.devolucoes(t); n != 0 {
		t.Errorf("devoluções = %d, esperada nenhuma", n)
	}
	c.conferirSaldo(t, "30")
}

func TestMeioComprimido(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	for i := range 10 {
		c.dose(t, "0.5", as(8, i))
	}
	c.conferirSaldo(t, "25")
}

func TestTravarOutroPaciente(t *testing.T) {
	c := novoCenario(t)
	outro := cenarioEm(t, c.pool)
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		r, err := estoque.Travar(ctx, tx, c.Paciente, c.remedio)
		if err == nil && r.ID != c.remedio {
			t.Errorf("remédio = %v, esperado %v", r.ID, c.remedio)
		}
		return err
	})
	ctx := context.Background()
	err := banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error {
		_, err := estoque.Travar(ctx, tx, c.Paciente, outro.remedio)
		return err
	})
	if !reflect.DeepEqual(err, web.Falha(http.StatusNotFound, "nao_encontrado", "")) {
		t.Errorf("erro = %v, esperado 404 nao_encontrado", err)
	}
}

// Enquanto uma transação segura o remédio, a outra espera.
func TestTravarSerializa(t *testing.T) {
	c := novoCenario(t)
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := estoque.Travar(ctx, tx, c.Paciente, c.remedio); err != nil {
			return err
		}
		err := banco.EmTransacao(ctx, c.pool, func(outra pgx.Tx) error {
			if _, err := outra.Exec(ctx, `SET LOCAL lock_timeout = '100ms'`); err != nil {
				return err
			}
			_, err := estoque.Travar(ctx, outra, c.Paciente, c.remedio)
			return err
		})
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Code != "55P03" {
			t.Errorf("erro = %v, esperado lock_not_available", err)
		}
		return nil
	})
}

// A devolução por Mover escaparia da hora da dose. Por isso só Devolver a grava.
func TestMoverRecusaMotivo(t *testing.T) {
	c := novoCenario(t)
	registro := c.dose(t, "1", as(8, 0))
	ctx := context.Background()
	for _, m := range []estoque.Movimento{
		{Motivo: "devolucao", Registro: &registro},
		{Motivo: "contagem"},
	} {
		m.ID, m.Paciente, m.Remedio, m.Autor = uuid.New(), c.Paciente, c.remedio, c.Responsavel
		m.Quantidade, m.OcorridoEm = dec("1"), as(9, 0)
		err := banco.EmTransacao(ctx, c.pool, func(tx pgx.Tx) error { return estoque.Mover(ctx, tx, m) })
		if err == nil {
			t.Errorf("motivo %q passou por Mover", m.Motivo)
		}
	}
}

// A anulação começa, espera o remédio, e uma contagem grava antes dela. Refazer a
// diferença na repetição do envio não pode incluir a devolução posterior.
func TestDevolucaoDepoisDaContagem(t *testing.T) {
	c := novoCenario(t)
	c.entrada(t, "30", as(7, 0))
	registro := c.dose(t, "1", as(8, 0))
	contagem := estoque.Contagem{
		ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio, Quantidade: dec("20"),
		OcorridoEm: as(10, 0), Autor: c.Cuidadoras[0],
	}
	var primeira decimal.Decimal
	c.naTransacao(t, func(ctx context.Context, anulacao pgx.Tx) error {
		// Outra transação, que começa depois e grava antes.
		c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) (err error) {
			primeira, err = estoque.Contar(ctx, tx, contagem)
			return err
		})
		return estoque.Devolver(ctx, anulacao, registro, c.Responsavel)
	})
	if n := c.devolucoes(t); n != 1 {
		t.Fatalf("devoluções = %d, esperada 1", n)
	}
	antes, err := repository.New(c.pool).ArmarioSaldoAntes(context.Background(), contagem.ID)
	if err != nil {
		t.Fatal(err)
	}
	if repetida := contagem.Quantidade.Sub(antes); !repetida.Equal(primeira) {
		t.Errorf("diferença na repetição = %s, na gravação = %s", repetida, primeira)
	}
}
