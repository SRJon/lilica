// Package acesso decide, num ponto só, quem entra em cada rota da API.
package acesso

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	parametroPaciente = "paciente"
	prefixoPaciente   = "/api/pacientes/"
)

var papeis = []string{"responsavel", "cuidadora"}

// Membro é o vínculo ativo de quem está na sessão com o paciente do caminho.
type Membro struct {
	Usuario, Paciente uuid.UUID
	Papel             string
	Fuso              *time.Location
}

type chaveMembro struct{}

// Atual devolve o Membro que o Proteger pôs no contexto. Em rota sem paciente,
// devolve o Membro vazio, com Fuso nulo.
func Atual(ctx context.Context) Membro {
	membro, _ := ctx.Value(chaveMembro{}).(Membro)
	return membro
}

// Proteger aplica a regra de acesso da rota. O conta.Autenticar vem por fora,
// menos em rota pública. Rota sem `Papeis` e sem `Publica` nega o acesso.
// Declaração contraditória causa pânico na montagem, como no http.ServeMux.
func Proteger(pool *pgxpool.Pool, rota web.Rota) http.Handler {
	if err := conferirRota(rota); err != nil {
		panic(fmt.Sprintf("acesso: rota %s %s: %v", rota.Metodo, rota.Padrao, err))
	}
	if rota.Publica {
		return web.Adaptar(rota.Handler)
	}
	return web.Adaptar(func(w http.ResponseWriter, r *http.Request) error {
		usuario := conta.Atual(r.Context())
		if usuario.ID == uuid.Nil {
			return web.Falha(http.StatusUnauthorized, "nao_autenticado", "")
		}
		if len(rota.Papeis) == 0 {
			return papelInsuficiente()
		}
		if exigeSoSessao(rota) {
			return rota.Handler(w, r)
		}
		membro, err := vinculo(r.Context(), pool, usuario.ID, r.PathValue(parametroPaciente))
		if err != nil {
			return err
		}
		if usuario.TermoAceitoEm == nil {
			return web.Falha(http.StatusForbidden, "termo_pendente", "")
		}
		if !slices.Contains(rota.Papeis, membro.Papel) {
			return papelInsuficiente()
		}
		return rota.Handler(w, r.WithContext(context.WithValue(r.Context(), chaveMembro{}, membro)))
	})
}

// vinculo lê o banco a cada chamada: um cache atrasaria a remoção. Id mal
// formado, paciente inexistente e falta de vínculo dão a mesma resposta.
func vinculo(ctx context.Context, pool *pgxpool.Pool, usuario uuid.UUID, id string) (Membro, error) {
	paciente, err := uuid.Parse(id)
	if err != nil {
		return Membro{}, naoEncontrado()
	}
	linha, err := repository.New(pool).VinculoAtivo(ctx, repository.VinculoAtivoParams{
		PacienteID: paciente,
		UsuarioID:  usuario,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Membro{}, naoEncontrado()
	}
	if err != nil {
		return Membro{}, fmt.Errorf("ler o vínculo: %w", err)
	}
	fuso, err := time.LoadLocation(linha.Fuso)
	if err != nil {
		return Membro{}, fmt.Errorf("ler o fuso do paciente: %w", err)
	}
	return Membro{Usuario: usuario, Paciente: paciente, Papel: linha.Papel, Fuso: fuso}, nil
}

func exigeSoSessao(rota web.Rota) bool { return slices.Contains(rota.Papeis, web.Logado) }

// conferirRota recusa a declaração que abriria uma rota de paciente por engano.
func conferirRota(rota web.Rota) error {
	if rota.Publica && len(rota.Papeis) > 0 {
		return errors.New("Publica não se mistura com Papeis")
	}
	soSessao := exigeSoSessao(rota)
	if soSessao && len(rota.Papeis) > 1 {
		return errors.New("web.Logado não se mistura com papel")
	}
	temPaciente := strings.Contains(rota.Padrao, "{"+parametroPaciente+"}")
	if rota.Publica || soSessao {
		// O prefixo pega o parâmetro com outro nome, que passaria sem vínculo.
		if temPaciente || strings.HasPrefix(rota.Padrao, prefixoPaciente) {
			return errors.New("rota de paciente exige papel")
		}
		return nil
	}
	if len(rota.Papeis) > 0 && !temPaciente {
		return errors.New("rota com papel exige {paciente} no caminho")
	}
	for _, papel := range rota.Papeis {
		if !slices.Contains(papeis, papel) {
			return fmt.Errorf("papel desconhecido: %q", papel)
		}
	}
	return nil
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }

func papelInsuficiente() error {
	return web.Falha(http.StatusForbidden, "papel_insuficiente", "")
}
