package plantao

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
	"github.com/SRJon/lilica/backend/internal/relato"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Rotas lista as rotas de plantão.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}/plantao"
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base, Papeis: []string{"responsavel", "cuidadora"}, Handler: getPlantao(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/assumir", Papeis: []string{"cuidadora"}, Handler: postAssumir(pool)},
	}
}

func getPlantao(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		var atual *Plantao
		err := banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) (err error) {
			atual, err = Atual(r.Context(), tx, acesso.Atual(r.Context()).Paciente, time.Now())
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, http.StatusOK, atual)
	}
}

type plantaoAssumido struct {
	Plantao       *Plantao       `json:"plantao"`
	TurnoAnterior *turnoAnterior `json:"turno_anterior"`
}

type turnoAnterior struct {
	Plantao   *Plantao          `json:"plantao"`
	Registros []relato.Registro `json:"registros"`
}

func postAssumir(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		ctx, membro := r.Context(), acesso.Atual(r.Context())
		var resposta plantaoAssumido
		status := http.StatusOK
		err := banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
			atual, novo, err := assumir(ctx, tx, membro)
			if err != nil {
				return err
			}
			if novo {
				status = http.StatusCreated
			}
			resposta.Plantao = atual
			resposta.TurnoAnterior, err = resumirAnterior(ctx, tx, membro.Paciente, atual.ID)
			return err
		})
		if err != nil {
			return err
		}
		return web.Responder(w, status, resposta)
	}
}

// resumirAnterior junta o último plantão com os registros válidos desde o início
// dele até o plantão atual, de qualquer autor. A consulta não traz o anulado. Sem
// plantão anterior, devolve nil.
func resumirAnterior(ctx context.Context, tx pgx.Tx, paciente, atual uuid.UUID) (*turnoAnterior, error) {
	passado, err := anterior(ctx, tx, paciente, atual)
	if passado == nil || err != nil {
		return nil, err
	}
	linhas, err := repository.New(tx).PlantaoRegistros(ctx, repository.PlantaoRegistrosParams{
		PacienteID: paciente, Plantao: passado.ID, Atual: atual,
	})
	if err != nil {
		return nil, fmt.Errorf("ler os registros do turno: %w", err)
	}
	turno := &turnoAnterior{Plantao: passado, Registros: make([]relato.Registro, 0, len(linhas))}
	for _, linha := range linhas {
		turno.Registros = append(turno.Registros, relato.Montar(linha.Registro, relato.Nomes{
			Autor: linha.AutorNome, Remedio: linha.RemedioNome, Unidade: linha.Unidade,
			ResolvidoPor: linha.ResolvidoPorNome, Divergente: linha.Divergente,
		}))
	}
	return turno, nil
}
