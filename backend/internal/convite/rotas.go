package convite

import (
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	codigoMaximo   = 200
	nomeMaximo     = 200
	aparelhoMaximo = 100
)

// Rotas lista as rotas que geram, consultam e usam convite.
func Rotas(pool *pgxpool.Pool, contas *conta.Servico, urlPublica string) []web.Rota {
	s := &servico{pool: pool, contas: contas, urlPublica: urlPublica}
	responsavel := []string{"responsavel"}
	return []web.Rota{
		{Metodo: http.MethodPost, Padrao: "/api/convites/consultar", Publica: true, Handler: s.postConsultar},
		{Metodo: http.MethodPost, Padrao: "/api/convites/usar", Publica: true, Handler: s.postUsar},
		{Metodo: http.MethodPost, Padrao: "/api/pacientes/{paciente}/convites", Papeis: responsavel, Handler: s.postConvite},
		{Metodo: http.MethodPost, Padrao: "/api/pacientes/{paciente}/equipe/{usuario}/redefinicao", Papeis: responsavel, Handler: s.postRedefinicao},
	}
}

type entradaConvite struct {
	Papel string `json:"papel"`
}

func (s *servico) postConvite(w http.ResponseWriter, r *http.Request) error {
	var entrada entradaConvite
	if err := web.LerJSON(r, &entrada); err != nil {
		return err
	}
	if !slices.Contains([]string{"responsavel", "cuidadora"}, entrada.Papel) {
		return entradaInvalida("papel")
	}
	novo, err := s.criar(r.Context(), acesso.Atual(r.Context()), tipoEntrada, &entrada.Papel, nil)
	if err != nil {
		return err
	}
	return responderLink(w, novo)
}

func (s *servico) postRedefinicao(w http.ResponseWriter, r *http.Request) error {
	autor := acesso.Atual(r.Context())
	destino, err := uuid.Parse(r.PathValue("usuario"))
	if err != nil {
		return naoEncontrado()
	}
	if err := s.conferirDestino(r.Context(), autor.Paciente, destino); err != nil {
		return err
	}
	novo, err := s.criar(r.Context(), autor, tipoRedefinicao, nil, &destino)
	if err != nil {
		return err
	}
	return responderLink(w, novo)
}

func responderLink(w http.ResponseWriter, novo link) error {
	w.Header().Set("Cache-Control", "no-store")
	return web.Responder(w, http.StatusCreated, novo)
}

type entradaConsulta struct {
	Codigo string `json:"codigo"`
}

// respostaConsulta tem tipo nulo quando o código não existe.
type respostaConsulta struct {
	Tipo     *string `json:"tipo"`
	Situacao string  `json:"situacao"`
}

func (s *servico) postConsultar(w http.ResponseWriter, r *http.Request) error {
	if err := s.contas.ConferirOrigem(r); err != nil {
		return err
	}
	var entrada entradaConsulta
	if err := web.LerJSON(r, &entrada); err != nil {
		return err
	}
	if err := conferirCodigo(entrada.Codigo); err != nil {
		return err
	}
	resposta := respostaConsulta{Situacao: situacaoInexistente}
	convite, err := repository.New(s.pool).ConviteLer(r.Context(), repository.ConviteLerParams{
		CodigoHash: credencial.HashDoToken(entrada.Codigo),
		Agora:      time.Now(),
	})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if err == nil {
		resposta = respostaConsulta{Tipo: &convite.Tipo, Situacao: convite.Situacao}
	}
	w.Header().Set("Cache-Control", "no-store")
	return web.Responder(w, http.StatusOK, resposta)
}

// entradaUso junta os dois corpos, porque só o banco sabe o tipo do convite. Os
// campos da conta são ponteiros para a redefinição recusar até o valor vazio.
type entradaUso struct {
	Codigo      string  `json:"codigo"`
	Senha       string  `json:"senha"`
	Nome        *string `json:"nome"`
	Telefone    *string `json:"telefone"`
	AceitoTermo *bool   `json:"aceito_termo"`
	Aparelho    *string `json:"aparelho"`
}

func (s *servico) postUsar(w http.ResponseWriter, r *http.Request) error {
	if err := s.contas.ConferirOrigem(r); err != nil {
		return err
	}
	var entrada entradaUso
	if err := web.LerJSON(r, &entrada); err != nil {
		return err
	}
	if err := conferirCodigo(entrada.Codigo); err != nil {
		return err
	}
	token, err := s.usar(r.Context(), entrada)
	if err != nil {
		return err
	}
	if token == "" {
		w.WriteHeader(http.StatusNoContent)
		return nil
	}
	return s.contas.ResponderSessao(w, r, token)
}

// campoDeConta devolve o primeiro campo que só vale no convite de entrada.
func (e entradaUso) campoDeConta() string {
	switch {
	case e.Nome != nil:
		return "nome"
	case e.Telefone != nil:
		return "telefone"
	case e.AceitoTermo != nil:
		return "aceito_termo"
	case e.Aparelho != nil:
		return "aparelho"
	}
	return ""
}

type contaNova struct {
	nome, telefone, aparelho string
	aceitoTermo              bool
}

// contaNova confere e normaliza os campos do convite de entrada.
func (e entradaUso) contaNova() (contaNova, error) {
	nome := strings.TrimSpace(valor(e.Nome))
	if nome == "" || utf8.RuneCountInString(nome) > nomeMaximo {
		return contaNova{}, entradaInvalida("nome")
	}
	telefone, err := credencial.NormalizarTelefone(valor(e.Telefone))
	if err != nil {
		return contaNova{}, entradaInvalida("telefone")
	}
	aparelho := valor(e.Aparelho)
	if utf8.RuneCountInString(aparelho) > aparelhoMaximo {
		return contaNova{}, entradaInvalida("aparelho")
	}
	return contaNova{nome: nome, telefone: telefone, aparelho: aparelho, aceitoTermo: valor(e.AceitoTermo)}, nil
}

// valor devolve o zero do tipo quando o campo não veio.
func valor[T any](campo *T) T {
	if campo == nil {
		var zero T
		return zero
	}
	return *campo
}

func conferirCodigo(codigo string) error {
	if codigo == "" || utf8.RuneCountInString(codigo) > codigoMaximo {
		return entradaInvalida("codigo")
	}
	return nil
}
