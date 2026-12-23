package equipe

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

// Rotas lista as rotas de equipe. As que geram link ficam no pacote convite.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	const base = "/api/pacientes/{paciente}/equipe"
	responsavel := []string{papelResponsavel}
	return []web.Rota{
		{Metodo: http.MethodGet, Padrao: base, Papeis: []string{papelResponsavel, papelCuidadora}, Handler: getEquipe(pool)},
		{Metodo: http.MethodPost, Padrao: base + "/{usuario}/remover", Papeis: responsavel, Handler: postAlterar(pool, remover)},
		{Metodo: http.MethodPost, Padrao: base + "/{usuario}/reativar", Papeis: responsavel, Handler: postAlterar(pool, reativar)},
	}
}

type equipe struct {
	Membros  []membro          `json:"membros"`
	Convites []convitePendente `json:"convites"`
}

type membro struct {
	UsuarioID uuid.UUID `json:"usuario_id"`
	Nome      string    `json:"nome"`
	Papel     string    `json:"papel"`
	Situacao  string    `json:"situacao"`
}

// convitePendente é o link ainda válido. O código só sai na criação, e aqui nem o hash é lido.
type convitePendente struct {
	ID             uuid.UUID `json:"id"`
	Tipo           string    `json:"tipo"`
	Papel          *string   `json:"papel"`
	UsuarioDestino *pessoa   `json:"usuario_destino"`
	ExpiraEm       time.Time `json:"expira_em"`
}

type pessoa struct {
	ID   uuid.UUID `json:"id"`
	Nome string    `json:"nome"`
}

func getEquipe(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		ctx, paciente := r.Context(), acesso.Atual(r.Context()).Paciente
		q := repository.New(pool)
		membros, err := q.EquipeMembros(ctx, paciente)
		if err != nil {
			return fmt.Errorf("listar os membros: %w", err)
		}
		convites, err := q.EquipeConvites(ctx, repository.EquipeConvitesParams{PacienteID: paciente, Agora: time.Now()})
		if err != nil {
			return fmt.Errorf("listar os convites: %w", err)
		}
		return web.Responder(w, http.StatusOK, montar(membros, convites))
	}
}

func montar(membros []repository.EquipeMembrosRow, convites []repository.EquipeConvitesRow) equipe {
	saida := equipe{Membros: make([]membro, 0, len(membros)), Convites: make([]convitePendente, 0, len(convites))}
	for _, m := range membros {
		saida.Membros = append(saida.Membros, membro{UsuarioID: m.UsuarioID, Nome: m.Nome, Papel: m.Papel, Situacao: m.Situacao})
	}
	for _, c := range convites {
		pendente := convitePendente{ID: c.ID, Tipo: c.Tipo, Papel: c.Papel, ExpiraEm: c.ExpiraEm.UTC()}
		if c.UsuarioDestinoID != nil && c.DestinoNome != nil {
			pendente.UsuarioDestino = &pessoa{ID: *c.UsuarioDestinoID, Nome: *c.DestinoNome}
		}
		saida.Convites = append(saida.Convites, pendente)
	}
	return saida
}

// alteracao muda o vínculo de uma pessoa dentro de uma transação.
type alteracao func(ctx context.Context, tx pgx.Tx, autor acesso.Membro, usuario uuid.UUID) error

func postAlterar(pool *pgxpool.Pool, alterar alteracao) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		usuario, err := uuid.Parse(r.PathValue("usuario"))
		if err != nil {
			return naoEncontrado()
		}
		err = banco.EmTransacao(r.Context(), pool, func(tx pgx.Tx) error {
			return alterar(r.Context(), tx, acesso.Atual(r.Context()), usuario)
		})
		if err != nil {
			return err
		}
		w.WriteHeader(http.StatusNoContent)
		return nil
	}
}
