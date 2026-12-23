package conta

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const nomeDoCookie = "lilica_sessao"

// Usuario é quem está na sessão. TermoAceitoEm nulo significa termo pendente.
type Usuario struct {
	ID            uuid.UUID
	Nome          string
	Telefone      string
	TermoAceitoEm *time.Time
	Sessao        uuid.UUID
}

type chaveUsuario struct{}

// Atual devolve quem o Autenticar pôs no contexto. Fora dele, devolve o Usuario
// vazio, com ID igual a uuid.Nil.
func Atual(ctx context.Context) Usuario {
	usuario, _ := ctx.Value(chaveUsuario{}).(Usuario)
	return usuario
}

// Autenticar só deixa passar quem tem sessão válida.
func (s *Servico) Autenticar(proximo http.Handler) http.Handler {
	return web.Adaptar(func(w http.ResponseWriter, r *http.Request) error {
		token, doCookie := tokenDe(r)
		if token == "" {
			return web.Falha(http.StatusUnauthorized, "nao_autenticado", "")
		}
		// Só o cookie vai sozinho no pedido de outro site. O Authorization, não.
		if doCookie && s.origem.Check(r) != nil {
			return web.Falha(http.StatusForbidden, "origem_recusada", "")
		}
		sessao, err := repository.New(s.pool).SessaoValida(r.Context(), repository.SessaoValidaParams{
			TokenHash: credencial.HashDoToken(token),
			Agora:     s.agora(),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return web.Falha(http.StatusUnauthorized, "nao_autenticado", "")
		}
		if err != nil {
			return fmt.Errorf("ler a sessão: %w", err)
		}
		ctx := context.WithValue(r.Context(), chaveUsuario{}, Usuario{
			ID:            sessao.UsuarioID,
			Nome:          sessao.Nome,
			Telefone:      sessao.Telefone,
			TermoAceitoEm: sessao.TermoAceitoEm,
			Sessao:        sessao.SessaoID,
		})
		proximo.ServeHTTP(w, r.WithContext(ctx))
		return nil
	})
}

// tokenDe lê o token. Authorization presente decide sozinho, mesmo mal formado.
func tokenDe(r *http.Request) (token string, doCookie bool) {
	if valor := r.Header.Get("Authorization"); valor != "" {
		esquema, token, _ := strings.Cut(valor, " ")
		if !strings.EqualFold(esquema, "Bearer") {
			return "", false
		}
		return strings.TrimSpace(token), false
	}
	cookie, err := r.Cookie(nomeDoCookie)
	if err != nil {
		return "", false
	}
	return cookie.Value, true
}
