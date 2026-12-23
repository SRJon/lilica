// Package estoque grava os movimentos de um remédio e calcula o saldo.
//
// Toda transação chama Travar antes das outras funções. Elas não conferem o
// paciente de novo.
package estoque

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Motivo diz por que o estoque se moveu.
type Motivo string

// Motivos aceitos por Mover. Devolução e contagem têm função própria.
const (
	Entrada Motivo = "entrada"
	Dose    Motivo = "dose"
)

// casasDaQuantidade segue o `numeric(12,3)` do banco.
const casasDaQuantidade = 3

// Movimento é uma entrada ou uma dose. A dose leva quantidade negativa e o
// registro que baixou o estoque.
type Movimento struct {
	ID         uuid.UUID
	Paciente   uuid.UUID
	Remedio    uuid.UUID
	Quantidade decimal.Decimal
	Motivo     Motivo
	Registro   *uuid.UUID
	OcorridoEm time.Time
	Autor      uuid.UUID
}

// Contagem é o valor absoluto que alguém contou.
type Contagem struct {
	ID         uuid.UUID
	Paciente   uuid.UUID
	Remedio    uuid.UUID
	Quantidade decimal.Decimal
	OcorridoEm time.Time
	Autor      uuid.UUID
}

// Travar segura a linha do remédio até o fim da transação e a devolve. Remédio
// de outro paciente volta 404, igual ao que não existe.
func Travar(ctx context.Context, tx pgx.Tx, paciente, remedio uuid.UUID) (repository.Remedio, error) {
	r, err := repository.New(tx).TravarRemedio(ctx, repository.TravarRemedioParams{ID: remedio, PacienteID: paciente})
	if errors.Is(err, pgx.ErrNoRows) {
		return repository.Remedio{}, web.Falha(http.StatusNotFound, "nao_encontrado", "")
	}
	if err != nil {
		return repository.Remedio{}, fmt.Errorf("travar o remédio: %w", err)
	}
	return r, nil
}

// Saldo é a última contagem mais os movimentos com hora posterior a ela (RF-27).
// Fica negativo quando a dose passa do que foi lançado.
func Saldo(ctx context.Context, tx pgx.Tx, remedio uuid.UUID) (decimal.Decimal, error) {
	return saldoAte(ctx, tx, remedio, nil)
}

// saldoAte ignora o que ocorreu depois de `ate`. Nulo não ignora nada.
func saldoAte(ctx context.Context, tx pgx.Tx, remedio uuid.UUID, ate *time.Time) (decimal.Decimal, error) {
	saldo, err := repository.New(tx).SaldoEstoque(ctx, repository.SaldoEstoqueParams{RemedioID: remedio, Ate: ate})
	if err != nil {
		return decimal.Decimal{}, fmt.Errorf("calcular o saldo: %w", err)
	}
	return saldo, nil
}

// Mover grava uma entrada ou uma dose. O banco recusa sinal trocado e segunda
// baixa do mesmo registro.
func Mover(ctx context.Context, tx pgx.Tx, m Movimento) error {
	if m.Motivo != Entrada && m.Motivo != Dose {
		return fmt.Errorf("mover o estoque: motivo %q não aceito", m.Motivo)
	}
	return inserir(ctx, tx, repository.InserirMovimentoParams{
		ID: m.ID, PacienteID: m.Paciente, RemedioID: m.Remedio, Quantidade: m.Quantidade,
		Motivo: string(m.Motivo), RegistroID: m.Registro, OcorridoEm: m.OcorridoEm, AutorID: m.Autor,
	})
}

// Devolver desfaz a baixa do registro, com a hora da dose (RF-06). Registro sem
// baixa, ou já devolvido, não altera nada.
func Devolver(ctx context.Context, tx pgx.Tx, registro, autor uuid.UUID) error {
	err := repository.New(tx).DevolverDose(ctx, repository.DevolverDoseParams{
		ID: uuid.New(), RegistroID: &registro, AutorID: autor,
	})
	if err != nil {
		return fmt.Errorf("devolver a dose: %w", err)
	}
	return nil
}

// Contar grava a contagem. A diferença é o contado menos o saldo na hora da
// contagem: negativa quando falta remédio.
func Contar(ctx context.Context, tx pgx.Tx, c Contagem) (diferenca decimal.Decimal, err error) {
	saldo, err := saldoAte(ctx, tx, c.Remedio, &c.OcorridoEm)
	if err != nil {
		return decimal.Decimal{}, err
	}
	contado := c.Quantidade.Round(casasDaQuantidade)
	err = inserir(ctx, tx, repository.InserirMovimentoParams{
		ID: c.ID, PacienteID: c.Paciente, RemedioID: c.Remedio, Quantidade: contado,
		Motivo: "contagem", OcorridoEm: c.OcorridoEm, AutorID: c.Autor,
	})
	if err != nil {
		return decimal.Decimal{}, err
	}
	return contado.Sub(saldo), nil
}

func inserir(ctx context.Context, tx pgx.Tx, p repository.InserirMovimentoParams) error {
	if err := repository.New(tx).InserirMovimento(ctx, p); err != nil {
		return fmt.Errorf("gravar o movimento de %s: %w", p.Motivo, err)
	}
	return nil
}
