package prescricao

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
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Rotas lista as rotas de prescrição.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}"
	todos := []string{"responsavel", "cuidadora"}
	return []web.Rota{
		{Metodo: http.MethodPost, Padrao: base + "/remedios/{remedio}/prescricoes", Papeis: todos, Handler: postNova(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/prescricoes/{prescricao}/alterar", Papeis: todos, Handler: postTroca[entradaDaTroca](pool)},
		{Metodo: http.MethodPost, Padrao: base + "/prescricoes/{prescricao}/voltar", Papeis: []string{"responsavel"}, Handler: postTroca[entradaDaVolta](pool)},
	}
}

// entradaNova é o esquema `NovaPrescricao` do contrato.
type entradaNova struct {
	ID uuid.UUID `json:"id"`
	// Parada é a parada aberta que a prescrição encerra. Nula é o cadastro comum.
	Parada *uuid.UUID `json:"parada"`
	// ConfirmaNome só é aceito com Parada, seja verdadeiro ou falso.
	ConfirmaNome *bool `json:"confirma_nome"`
	regra
}

func (e entradaNova) validar() error {
	if e.ID == uuid.Nil {
		return campoInvalido("id")
	}
	if e.Parada != nil && *e.Parada == uuid.Nil {
		return campoInvalido("parada")
	}
	if e.Parada == nil && e.ConfirmaNome != nil {
		return campoInvalido("confirma_nome")
	}
	return e.regra.validar()
}

func postNova(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		remedio, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return naoEncontrada()
		}
		var e entradaNova
		if err := web.LerJSON(r, &e); err != nil {
			return err
		}
		if err := e.validar(); err != nil {
			return err
		}
		return responder(w, r, pool, func(ctx context.Context, tx pgx.Tx, m acesso.Membro) (repository.PrescricaoLerRow, bool, error) {
			return criar(ctx, tx, m, remedio, e, time.Now)
		})
	}
}

// postTroca atende a alteração e a volta, que são a mesma troca.
func postTroca[E interface {
	validar() error
	troca() troca
}](pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, err := uuid.Parse(r.PathValue("prescricao"))
		if err != nil {
			return naoEncontrada()
		}
		var e E
		if err := web.LerJSON(r, &e); err != nil {
			return err
		}
		if err := e.validar(); err != nil {
			return err
		}
		return responder(w, r, pool, func(ctx context.Context, tx pgx.Tx, m acesso.Membro) (repository.PrescricaoLerRow, bool, error) {
			return trocar(ctx, tx, m, id, e.troca(), time.Now)
		})
	}
}

// responder executa a gravação numa transação. A prescrição nova volta 201, e o
// pedido repetido volta 200.
func responder(w http.ResponseWriter, r *http.Request, pool *pgxpool.Pool, gravacao func(context.Context, pgx.Tx, acesso.Membro) (repository.PrescricaoLerRow, bool, error)) error {
	var l repository.PrescricaoLerRow
	var criada bool
	err := banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) (err error) {
		l, criada, err = gravacao(r.Context(), tx, acesso.Atual(r.Context()))
		return err
	})
	if err != nil {
		return err
	}
	status := http.StatusOK
	if criada {
		status = http.StatusCreated
	}
	return web.Responder(w, status, paraContrato(l))
}

type pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}

// contrato é o esquema `Prescricao` da API.
type contrato struct {
	ID                  uuid.UUID        `json:"id"`
	RemedioID           uuid.UUID        `json:"remedio_id"`
	SerieID             uuid.UUID        `json:"serie_id"`
	Tipo                string           `json:"tipo"`
	Quantidade          *decimal.Decimal `json:"quantidade"`
	Horarios            []string         `json:"horarios"`
	HorariosPrimeiroDia []string         `json:"horarios_primeiro_dia"`
	DiasSemana          []int16          `json:"dias_semana"`
	Inicio              string           `json:"inicio"`
	Fim                 *string          `json:"fim"`
	EncerradaEm         *time.Time       `json:"encerrada_em"`
	SubstituidaPor      *uuid.UUID       `json:"substituida_por"`
	IntervaloMinimoMin  *int32           `json:"intervalo_minimo_min"`
	MaximoDia           *int32           `json:"maximo_dia"`
	Orientacao          string           `json:"orientacao"`
	ReferenciaDia       *decimal.Decimal `json:"referencia_dia"`
	TemAnterior         bool             `json:"tem_anterior"`
	Autor               pessoa           `json:"autor"`
}

func paraContrato(l repository.PrescricaoLerRow) contrato {
	p := l.Prescricao
	c := contrato{
		ID: p.ID, RemedioID: p.RemedioID, SerieID: p.SerieID, Tipo: p.Tipo, Quantidade: p.Quantidade,
		Horarios: p.Horarios, HorariosPrimeiroDia: p.HorariosPrimeiroDia, DiasSemana: p.DiasSemana,
		Inicio: p.Inicio.Format(time.DateOnly), SubstituidaPor: p.SubstituidaPor,
		IntervaloMinimoMin: p.IntervaloMinimoMin, MaximoDia: p.MaximoDia, Orientacao: p.Orientacao,
		ReferenciaDia: p.ReferenciaDia, TemAnterior: l.AnteriorID != nil, Autor: pessoa{ID: p.AutorID, Nome: l.AutorNome},
	}
	if p.Fim != nil {
		fim := p.Fim.Format(time.DateOnly)
		c.Fim = &fim
	}
	if p.EncerradaEm != nil {
		encerrada := p.EncerradaEm.UTC()
		c.EncerradaEm = &encerrada
	}
	return c
}
