package armario

import (
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const movimentosPorPagina = 50

// movimento é o esquema `MovimentoDeEstoque` do contrato.
type movimento struct {
	ID         uuid.UUID       `json:"id"`
	Motivo     string          `json:"motivo"`
	Quantidade decimal.Decimal `json:"quantidade"`
	Saldo      decimal.Decimal `json:"saldo"`
	DoseAMais  bool            `json:"dose_a_mais"`
	OcorridoEm time.Time       `json:"ocorrido_em"`
	Autor      pessoa          `json:"autor"`
}

type paginaDeMovimentos struct {
	Itens         []movimento `json:"itens"`
	ProximoCursor *uuid.UUID  `json:"proximo_cursor"`
}

func getMovimentos(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		remedio, err := uuid.Parse(r.PathValue("remedio"))
		if err != nil {
			return web.Falha(http.StatusNotFound, "nao_encontrado", "")
		}
		var cursor *uuid.UUID
		if r.URL.Query().Has("cursor") {
			id, err := uuid.Parse(r.URL.Query().Get("cursor"))
			if err != nil {
				return campoInvalido("cursor")
			}
			cursor = &id
		}
		ctx, paciente, consultas := r.Context(), acesso.Atual(r.Context()).Paciente, repository.New(pool)
		// O Proteger não sabe de quem é o remédio do caminho.
		existe, err := consultas.HistoricoRemedioExiste(ctx, repository.HistoricoRemedioExisteParams{
			PacienteID: paciente, RemedioID: remedio,
		})
		if err != nil {
			return fmt.Errorf("procurar o remédio: %w", err)
		}
		if !existe {
			return web.Falha(http.StatusNotFound, "nao_encontrado", "")
		}
		// Uma linha a mais diz se há outra página.
		linhas, err := consultas.MovimentosListar(ctx, repository.MovimentosListarParams{
			PacienteID: paciente, RemedioID: remedio, Cursor: cursor, Limite: movimentosPorPagina + 1,
		})
		if err != nil {
			return fmt.Errorf("listar os movimentos: %w", err)
		}
		return web.Responder(w, http.StatusOK, montarPagina(linhas))
	}
}

func montarPagina(linhas []repository.MovimentosListarRow) paginaDeMovimentos {
	var p paginaDeMovimentos
	if len(linhas) > movimentosPorPagina {
		linhas = linhas[:movimentosPorPagina]
		p.ProximoCursor = &linhas[movimentosPorPagina-1].ID
	}
	p.Itens = make([]movimento, 0, len(linhas))
	for _, l := range linhas {
		p.Itens = append(p.Itens, movimento{
			ID: l.ID, Motivo: l.Motivo, Quantidade: l.Quantidade, Saldo: l.Saldo, DoseAMais: l.DoseAMais,
			OcorridoEm: l.OcorridoEm.UTC(), Autor: pessoa{ID: l.AutorID, Nome: l.AutorNome},
		})
	}
	return p
}
