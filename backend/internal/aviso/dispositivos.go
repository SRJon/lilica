package aviso

import (
	"errors"
	"net/http"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	tokenMaximo = 4096
	// limiteDoIndice é o SQLSTATE de valor grande demais para o índice único.
	limiteDoIndice = "54000"
)

type rotas struct{ pool *pgxpool.Pool }

// Rotas lista as rotas dos aparelhos que recebem push.
func Rotas(pool *pgxpool.Pool) []web.Rota {
	r := rotas{pool: pool}
	logado := []string{web.Logado}
	return []web.Rota{
		{Metodo: http.MethodPut, Padrao: "/api/dispositivos/{id}", Papeis: logado, Handler: r.put},
		{Metodo: http.MethodDelete, Padrao: "/api/dispositivos/{id}", Papeis: logado, Handler: r.delete},
	}
}

type entradaDispositivo struct {
	Token      string `json:"token"`
	Plataforma string `json:"plataforma"`
}

func (rt rotas) put(w http.ResponseWriter, r *http.Request) error {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return entradaInvalida("id")
	}
	var entrada entradaDispositivo
	if err := web.LerJSON(r, &entrada); err != nil {
		return err
	}
	if entrada.Token == "" || utf8.RuneCountInString(entrada.Token) > tokenMaximo {
		return entradaInvalida("token")
	}
	if entrada.Plataforma != "android" && entrada.Plataforma != "web" {
		return entradaInvalida("plataforma")
	}

	ctx, usuario := r.Context(), conta.Atual(r.Context())
	err = banco.EmTransacao(ctx, rt.pool, func(tx pgx.Tx) error {
		q := repository.New(tx)
		if err := q.TravarToken(ctx, entrada.Token); err != nil {
			return err
		}
		if err := q.SoltarToken(ctx, repository.SoltarTokenParams{Token: entrada.Token, ID: id}); err != nil {
			return err
		}
		linhas, err := q.GravarDispositivo(ctx, repository.GravarDispositivoParams{
			ID:         id,
			UsuarioID:  usuario.ID,
			SessaoID:   usuario.Sessao,
			Token:      entrada.Token,
			Plataforma: entrada.Plataforma,
		})
		if err != nil {
			return err
		}
		if linhas == 0 {
			return web.Falha(http.StatusConflict, "id_em_uso", "")
		}
		return nil
	})
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == limiteDoIndice {
		return entradaInvalida("token")
	}
	if err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (rt rotas) delete(w http.ResponseWriter, r *http.Request) error {
	naoEncontrado := web.Falha(http.StatusNotFound, "nao_encontrado", "")
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return naoEncontrado
	}
	linhas, err := repository.New(rt.pool).ApagarDispositivo(r.Context(), repository.ApagarDispositivoParams{
		ID:        id,
		UsuarioID: conta.Atual(r.Context()).ID,
	})
	if err != nil {
		return err
	}
	if linhas == 0 {
		return naoEncontrado
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func entradaInvalida(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}
