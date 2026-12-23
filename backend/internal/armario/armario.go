// Package armario recebe a compra, a contagem e a abertura de embalagem de um
// remédio. A conta do estoque mora em estoque, e a previsão mora em reposicao.
package armario

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	motivoEntrada  = "entrada"
	motivoContagem = "contagem"

	casasDaQuantidade = 3
)

// maiorQuantidade é o que cabe em `numeric(12,3)`.
var maiorQuantidade = decimal.RequireFromString("999999999.999")

// fracoes diz quanto resta na embalagem aberta.
var fracoes = map[string]decimal.Decimal{
	"cheio":        decimal.RequireFromString("1"),
	"tres_quartos": decimal.RequireFromString("0.75"),
	"metade":       decimal.RequireFromString("0.5"),
	"um_quarto":    decimal.RequireFromString("0.25"),
	"vazio":        decimal.Zero,
}

// pedido é o contexto comum dos três envios. O remédio já está travado e é do
// paciente do membro.
type pedido struct {
	membro  acesso.Membro
	remedio repository.Remedio
	agora   time.Time
}

// entrar soma as embalagens e encerra a reposição em curso. A repetição do
// envio devolve o gravado, com criado falso, e não mexe na reposição (RF-07).
func entrar(ctx context.Context, tx pgx.Tx, p pedido, e novaEntrada) (g entradaGravada, criado bool, err error) {
	gravado, err := movimentoGravado(ctx, tx, p, e.ID, motivoEntrada)
	if err != nil {
		return g, false, err
	}
	g.ID = e.ID
	if gravado != nil {
		g.Quantidade = gravado.Quantidade
	} else {
		g.Quantidade = p.remedio.Rendimento.Mul(decimal.NewFromInt(int64(e.Embalagens)))
		if g.Quantidade.GreaterThan(maiorQuantidade) {
			return g, false, campoInvalido("embalagens")
		}
		err := estoque.Mover(ctx, tx, estoque.Movimento{
			ID: e.ID, Paciente: p.membro.Paciente, Remedio: p.remedio.ID, Quantidade: g.Quantidade,
			Motivo: estoque.Entrada, OcorridoEm: e.OcorridoEm, Autor: p.membro.Usuario,
		})
		if err != nil {
			return g, false, err
		}
		if err := reposicao.Comprar(ctx, tx, p.membro.Paciente, p.remedio.ID, p.agora); err != nil {
			return g, false, err
		}
	}
	g.situacao, err = lerSituacao(ctx, tx, p)
	return g, gravado == nil, err
}

// contar grava o valor contado e avalia a reposição. A repetição devolve a
// diferença da hora da gravação.
func contar(ctx context.Context, tx pgx.Tx, p pedido, e novaContagem) (g contagemGravada, criado bool, err error) {
	gravado, err := movimentoGravado(ctx, tx, p, e.ID, motivoContagem)
	if err != nil {
		return g, false, err
	}
	g.ID = e.ID
	if gravado != nil {
		antes, err := repository.New(tx).ArmarioSaldoAntes(ctx, e.ID)
		if err != nil {
			return g, false, fmt.Errorf("ler o saldo anterior à contagem: %w", err)
		}
		g.Quantidade, g.Diferenca = gravado.Quantidade, gravado.Quantidade.Sub(antes)
	} else {
		if g.Quantidade, err = e.total(p.remedio.Rendimento); err != nil {
			return g, false, err
		}
		g.Diferenca, err = estoque.Contar(ctx, tx, estoque.Contagem{
			ID: e.ID, Paciente: p.membro.Paciente, Remedio: p.remedio.ID, Quantidade: g.Quantidade,
			OcorridoEm: e.OcorridoEm, Autor: p.membro.Usuario,
		})
		if err != nil {
			return g, false, err
		}
		if err := reposicao.Avaliar(ctx, tx, p.membro.Paciente, p.remedio.ID, p.agora); err != nil {
			return g, false, err
		}
	}
	g.situacao, err = lerSituacao(ctx, tx, p)
	return g, gravado == nil, err
}

// abrir grava a embalagem com o vencimento no fuso do paciente e encerra a
// anterior (RF-38).
func abrir(ctx context.Context, tx pgx.Tx, p pedido, e novaAbertura) (g embalagemAberta, criado bool, err error) {
	q := repository.New(tx)
	linha, err := q.ArmarioEmbalagem(ctx, e.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		criado = true
		if err := inserirEmbalagem(ctx, q, p, e); err != nil {
			return g, false, err
		}
		linha, err = q.ArmarioEmbalagem(ctx, e.ID)
	}
	if err != nil {
		return g, false, fmt.Errorf("ler a embalagem: %w", err)
	}
	a := linha.EmbalagemAberta
	if !p.mesmoEnvio(a.PacienteID, a.RemedioID, a.AutorID) {
		return g, false, idEmUso()
	}
	g = embalagemAberta{ID: a.ID, AbertaEm: a.AbertaEm.UTC(), Autor: pessoa{ID: a.AutorID, Nome: linha.AutorNome}}
	if a.VenceEm != nil {
		dia := a.VenceEm.Format(time.DateOnly)
		g.VenceEm = &dia
	}
	if a.EncerradaEm != nil {
		fim := a.EncerradaEm.UTC()
		g.EncerradaEm = &fim
	}
	return g, criado, nil
}

func inserirEmbalagem(ctx context.Context, q *repository.Queries, p pedido, e novaAbertura) error {
	var vence *time.Time
	if validade := p.remedio.ValidadeAbertoDias; validade != nil {
		v := agenda.Dia(e.AbertaEm, p.membro.Fuso).AddDate(0, 0, int(*validade))
		vence = &v
	}
	// Antes de abrir: o banco aceita uma embalagem em uso por remédio.
	err := q.ArmarioEncerrarAnterior(ctx, repository.ArmarioEncerrarAnteriorParams{
		AbertaEm: &e.AbertaEm, PacienteID: p.membro.Paciente, RemedioID: p.remedio.ID,
	})
	if err != nil {
		return fmt.Errorf("encerrar a embalagem anterior: %w", err)
	}
	err = q.ArmarioAbrir(ctx, repository.ArmarioAbrirParams{
		ID: e.ID, PacienteID: p.membro.Paciente, RemedioID: p.remedio.ID,
		AbertaEm: e.AbertaEm, VenceEm: vence, AutorID: p.membro.Usuario,
	})
	if err != nil {
		return fmt.Errorf("gravar a embalagem: %w", err)
	}
	return nil
}

// movimentoGravado acha o envio repetido (RF-07). Nulo é envio novo. Id de outro
// autor, paciente, remédio ou motivo volta 409.
func movimentoGravado(ctx context.Context, tx pgx.Tx, p pedido, id uuid.UUID, motivo string) (*repository.MovimentoEstoque, error) {
	m, err := repository.New(tx).ArmarioMovimento(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("procurar o movimento: %w", err)
	}
	if m.Motivo != motivo || !p.mesmoEnvio(m.PacienteID, m.RemedioID, m.AutorID) {
		return nil, idEmUso()
	}
	return &m, nil
}

func (p pedido) mesmoEnvio(paciente, remedio, autor uuid.UUID) bool {
	return paciente == p.membro.Paciente && remedio == p.remedio.ID && autor == p.membro.Usuario
}

// lerSituacao usa a mesma previsão que abre a reposição.
func lerSituacao(ctx context.Context, tx pgx.Tx, p pedido) (situacao, error) {
	saldo, err := estoque.Saldo(ctx, tx, p.remedio.ID)
	if err != nil {
		return situacao{}, err
	}
	e, err := reposicao.Estimar(ctx, tx, p.remedio, p.membro.Fuso, p.agora)
	if err != nil {
		return situacao{}, err
	}
	return situacao{Saldo: saldo, DiasRestantes: e.Dias}, nil
}

// idRepetido reconhece o id que outra transação gravou depois da procura. A
// trava é por remédio, então o dono é outro remédio.
func idRepetido(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) &&
		(pg.ConstraintName == "movimentos_estoque_pkey" || pg.ConstraintName == "embalagens_abertas_pkey")
}

func idEmUso() error { return web.Falha(http.StatusConflict, "id_em_uso", "") }

func campoInvalido(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}
