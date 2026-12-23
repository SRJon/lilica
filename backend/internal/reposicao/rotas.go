package reposicao

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Rotas lista as rotas de reposição.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}/reposicoes"
	papeis := []string{"responsavel", "cuidadora"}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base, Papeis: papeis, Handler: getLista(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/{reposicao}/assumir", Papeis: papeis, Handler: postAcao(pool, assumir)},
		{Metodo: http.MethodPost, Padrao: base + "/{reposicao}/receita", Papeis: papeis, Handler: postAcao(pool, pedirReceita)},
	}
}

type pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}

// item é o esquema `Reposicao` do contrato.
type item struct {
	ID             uuid.UUID `json:"id"`
	RemedioID      uuid.UUID `json:"remedio_id"`
	RemedioNome    string    `json:"remedio_nome"`
	ExigeReceita   bool      `json:"exige_receita"`
	DiasRestantes  *int      `json:"dias_restantes"`
	DosesRestantes *int      `json:"doses_restantes"`
	Situacao       string    `json:"situacao"`
	SituacaoDesde  time.Time `json:"situacao_desde"`
	Responsavel    *pessoa   `json:"responsavel"`
}

type lista struct {
	Itens []item `json:"itens"`
}

func getLista(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var resposta lista
		err := banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) (err error) {
			resposta.Itens, err = listar(r.Context(), tx, acesso.Atual(r.Context()), nil, time.Now())
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, http.StatusOK, resposta)
	}
}

// acao altera uma reposição em curso do paciente e devolve quantas linhas mudou.
type acao func(ctx context.Context, q *repository.Queries, m acesso.Membro, id uuid.UUID, agora time.Time) (int64, error)

func assumir(ctx context.Context, q *repository.Queries, m acesso.Membro, id uuid.UUID, _ time.Time) (int64, error) {
	return q.ReposicaoAssumir(ctx, repository.ReposicaoAssumirParams{UsuarioID: m.Usuario, ID: id, PacienteID: m.Paciente})
}

func pedirReceita(ctx context.Context, q *repository.Queries, m acesso.Membro, id uuid.UUID, agora time.Time) (int64, error) {
	return q.ReposicaoPedirReceita(ctx, repository.ReposicaoPedirReceitaParams{Agora: agora, ID: id, PacienteID: m.Paciente})
}

// postAcao responde 404 igual para id mal formado, reposição encerrada e
// reposição de outro paciente.
func postAcao(pool *pgxpool.Pool, executar acao) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		ctx, membro, agora := r.Context(), acesso.Atual(r.Context()), time.Now()
		id, err := uuid.Parse(r.PathValue("reposicao"))
		if err != nil {
			return naoEncontrada()
		}
		var itens []item
		err = banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
			n, err := executar(ctx, repository.New(tx), membro, id, agora)
			if err != nil {
				return fmt.Errorf("alterar a reposição: %w", err)
			}
			if n == 0 {
				return naoEncontrada()
			}
			itens, err = listar(ctx, tx, membro, &id, agora)
			return err
		})
		if err != nil {
			return err
		}
		if len(itens) != 1 {
			return fmt.Errorf("reler a reposição: %d linhas", len(itens))
		}
		return web.Responder(w, http.StatusOK, itens[0])
	}
}

// listar traz as reposições em curso do paciente. Com `id`, só aquela.
func listar(ctx context.Context, tx pgx.Tx, m acesso.Membro, id *uuid.UUID, agora time.Time) ([]item, error) {
	linhas, err := repository.New(tx).ReposicaoListar(ctx, repository.ReposicaoListarParams{PacienteID: m.Paciente, ID: id})
	if err != nil {
		return nil, fmt.Errorf("listar as reposições: %w", err)
	}
	itens := make([]item, 0, len(linhas))
	for _, l := range linhas {
		e, err := Estimar(ctx, tx, l.Remedio, m.Fuso, agora)
		if err != nil {
			return nil, err
		}
		i := item{
			ID: l.Reposicao.ID, RemedioID: l.Remedio.ID, RemedioNome: l.Remedio.Nome, ExigeReceita: l.Remedio.ExigeReceita,
			DiasRestantes: e.Dias, DosesRestantes: e.Doses,
			Situacao: l.Reposicao.Situacao, SituacaoDesde: l.Reposicao.SituacaoDesde.UTC(),
		}
		if l.Reposicao.ResponsavelID != nil && l.ResponsavelNome != nil {
			i.Responsavel = &pessoa{ID: *l.Reposicao.ResponsavelID, Nome: *l.ResponsavelNome}
		}
		itens = append(itens, i)
	}
	return itens, nil
}

func naoEncontrada() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
