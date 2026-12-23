package armario

import (
	"context"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/web"
)

// maximoEmbalagens é o teto do contrato por envio.
const maximoEmbalagens = 1000

// Rotas lista as rotas de movimentação, entrada, contagem e abertura de embalagem.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}/remedios/{remedio}"
	papeis := []string{"responsavel", "cuidadora"}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base + "/movimentos", Papeis: papeis, Handler: getMovimentos(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/entradas", Papeis: papeis, Handler: postar(pool, entrar)},
		{Metodo: http.MethodPost, Padrao: base + "/contagens", Papeis: papeis, Handler: postar(pool, contar)},
		{Metodo: http.MethodPost, Padrao: base + "/aberturas", Papeis: papeis, Handler: postar(pool, abrir)},
	}
}

type envio interface {
	validar(agora time.Time) error
}

// postar lê o envio, trava o remédio do paciente e grava. Responde 201 no envio
// novo e 200 na repetição.
func postar[E envio, G any](pool *pgxpool.Pool, gravar func(context.Context, pgx.Tx, pedido, E) (G, bool, error)) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		ctx, membro, agora := r.Context(), acesso.Atual(r.Context()), time.Now()
		remedio, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return web.Falha(http.StatusNotFound, "nao_encontrado", "")
		}
		var e E
		if err := web.LerJSON(r, &e); err != nil {
			return err
		}
		if err := e.validar(agora); err != nil {
			return err
		}
		var gravado G
		var criado bool
		err = banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
			// O Proteger não sabe de quem é o remédio do caminho. Travar confere.
			travado, err := estoque.Travar(ctx, tx, membro.Paciente, remedio)
			if err != nil {
				return err
			}
			gravado, criado, err = gravar(ctx, tx, pedido{membro: membro, remedio: travado, agora: agora}, e)
			return err
		})
		if idRepetido(err) {
			return idEmUso()
		}
		if err != nil {
			return err
		}
		status := http.StatusOK
		if criado {
			status = http.StatusCreated
		}
		return web.Responder(w, status, gravado)
	}
}

type novaEntrada struct {
	ID         uuid.UUID `json:"id"`
	Embalagens int       `json:"embalagens"`
	OcorridoEm time.Time `json:"ocorrido_em"`
}

func (e novaEntrada) validar(agora time.Time) error {
	if err := validarFato(e.ID, "ocorrido_em", e.OcorridoEm, agora); err != nil {
		return err
	}
	if e.Embalagens < 1 || e.Embalagens > maximoEmbalagens {
		return campoInvalido("embalagens")
	}
	return nil
}

// novaContagem vem de uma de duas formas: `quantidade`, ou `fechadas` com `fracao`.
type novaContagem struct {
	ID         uuid.UUID        `json:"id"`
	OcorridoEm time.Time        `json:"ocorrido_em"`
	Quantidade *decimal.Decimal `json:"quantidade"`
	Fechadas   *int             `json:"fechadas"`
	Fracao     *string          `json:"fracao"`
}

func (e novaContagem) validar(agora time.Time) error {
	if err := validarFato(e.ID, "ocorrido_em", e.OcorridoEm, agora); err != nil {
		return err
	}
	if e.Quantidade == nil && e.Fechadas == nil && e.Fracao == nil {
		return campoInvalido("quantidade")
	}
	if e.Quantidade != nil {
		switch {
		case e.Quantidade.IsNegative():
			return campoInvalido("quantidade")
		case e.Fechadas != nil:
			return campoInvalido("fechadas")
		case e.Fracao != nil:
			return campoInvalido("fracao")
		}
		return nil
	}
	if e.Fechadas == nil || *e.Fechadas < 0 || *e.Fechadas > maximoEmbalagens {
		return campoInvalido("fechadas")
	}
	if e.Fracao == nil {
		return campoInvalido("fracao")
	}
	if _, ok := fracoes[*e.Fracao]; !ok {
		return campoInvalido("fracao")
	}
	return nil
}

// total converte a contagem já validada em unidades.
func (e novaContagem) total(rendimento decimal.Decimal) (decimal.Decimal, error) {
	if e.Quantidade != nil {
		return *e.Quantidade, nil
	}
	embalagens := decimal.NewFromInt(int64(*e.Fechadas)).Add(fracoes[*e.Fracao])
	total := rendimento.Mul(embalagens).Round(casasDaQuantidade)
	if total.GreaterThan(maiorQuantidade) {
		return decimal.Decimal{}, campoInvalido("fechadas")
	}
	return total, nil
}

type novaAbertura struct {
	ID       uuid.UUID `json:"id"`
	AbertaEm time.Time `json:"aberta_em"`
}

func (e novaAbertura) validar(agora time.Time) error {
	return validarFato(e.ID, "aberta_em", e.AbertaEm, agora)
}

// validarFato recusa a hora futura: uma contagem adiantada esconderia as doses
// seguintes do saldo (RF-27).
func validarFato(id uuid.UUID, campo string, quando, agora time.Time) error {
	if id == uuid.Nil {
		return campoInvalido("id")
	}
	if !web.HoraDeFato(quando, agora) {
		return campoInvalido(campo)
	}
	return nil
}

// situacao é o estoque depois do envio.
type situacao struct {
	Saldo         decimal.Decimal `json:"saldo"`
	DiasRestantes *int            `json:"dias_restantes"`
}

type entradaGravada struct {
	ID         uuid.UUID       `json:"id"`
	Quantidade decimal.Decimal `json:"quantidade"`
	situacao
}

type contagemGravada struct {
	ID         uuid.UUID       `json:"id"`
	Quantidade decimal.Decimal `json:"quantidade"`
	Diferenca  decimal.Decimal `json:"diferenca"`
	situacao
}

type embalagemAberta struct {
	ID          uuid.UUID  `json:"id"`
	AbertaEm    time.Time  `json:"aberta_em"`
	VenceEm     *string    `json:"vence_em"`
	EncerradaEm *time.Time `json:"encerrada_em"`
	Autor       pessoa     `json:"autor"`
}

type pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}
