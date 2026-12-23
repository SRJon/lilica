package conta

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	aparelhoMaximo = 100
)

// Rotas lista as rotas de sessão e da própria conta.
func (s *Servico) Rotas() []web.Rota {
	logado := []string{web.Logado}
	return []web.Rota{
		{Metodo: http.MethodPost, Padrao: "/api/sessoes", Publica: true, Handler: s.postSessao},
		{Metodo: http.MethodDelete, Padrao: "/api/sessoes/atual", Papeis: logado, Handler: s.deleteSessao},
		{Metodo: http.MethodGet, Padrao: "/api/eu", Papeis: logado, Handler: s.getEu},
		{Metodo: http.MethodPost, Padrao: "/api/eu/termo", Papeis: logado, Handler: s.postTermo},
	}
}

type entradaLogin struct {
	Telefone string `json:"telefone"`
	Senha    string `json:"senha"`
	Aparelho string `json:"aparelho"`
}

func (s *Servico) postSessao(w http.ResponseWriter, r *http.Request) error {
	if err := s.ConferirOrigem(r); err != nil {
		return err
	}
	var entrada entradaLogin
	if err := web.LerJSON(r, &entrada); err != nil {
		return err
	}
	telefone, err := credencial.NormalizarTelefone(entrada.Telefone)
	if err != nil {
		return entradaInvalida("telefone")
	}
	if err := conferirTamanho(entrada.Senha); err != nil {
		return err
	}
	// O PostgreSQL recusa o caractere nulo em texto.
	if utf8.RuneCountInString(entrada.Aparelho) > aparelhoMaximo || strings.ContainsRune(entrada.Aparelho, 0) {
		return entradaInvalida("aparelho")
	}

	var token string
	err = s.comLimite(r, telefone, func() (err error) {
		token, err = s.entrar(r.Context(), telefone, entrada.Senha, entrada.Aparelho)
		return err
	})
	if err != nil {
		return err
	}
	return s.ResponderSessao(w, r, token)
}

// ConferirSenha pede de novo a senha de quem está na sessão, para uma ação sem
// volta. As falhas contam junto com as do login.
func (s *Servico) ConferirSenha(r *http.Request, senha string) error {
	if err := conferirTamanho(senha); err != nil {
		return err
	}
	telefone := Atual(r.Context()).Telefone
	return s.comLimite(r, telefone, func() error {
		usuario, err := repository.New(s.pool).ContaPorTelefone(r.Context(), telefone)
		if err != nil {
			return err
		}
		if !s.confere(usuario.SenhaHash, senha) {
			return errCredencial
		}
		return nil
	})
}

// comLimite conta a tentativa por telefone e por IP. Só a senha errada fica
// contada: acerto e falha do servidor devolvem a reserva.
func (s *Servico) comLimite(r *http.Request, telefone string, tentar func() error) error {
	instante, chaves := s.agora(), []string{prefixoDeFone + telefone, chaveIP(r)}
	if !s.limite.reservar(instante, chaves...) {
		return web.Falha(http.StatusTooManyRequests, "muitas_tentativas", "")
	}
	err := tentar()
	if errors.Is(err, errCredencial) {
		return web.Falha(http.StatusUnauthorized, "credencial_invalida", "")
	}
	s.limite.devolver(instante, chaves...)
	return err
}

func conferirTamanho(senha string) error {
	if senha == "" || utf8.RuneCountInString(senha) > credencial.SenhaMaxima {
		return entradaInvalida("senha")
	}
	return nil
}

// ConferirOrigem vale para toda rota pública que abre sessão. Sem ela, outro
// site abriria neste navegador a sessão de uma conta dele.
func (s *Servico) ConferirOrigem(r *http.Request) error {
	if !doApp(r) && s.origem.Check(r) != nil {
		return web.Falha(http.StatusForbidden, "origem_recusada", "")
	}
	return nil
}

func entradaInvalida(campo string) error {
	return web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", campo)
}

// doApp diz se o pedido vem do APK. Outro site não consegue mandar o cabeçalho
// sem a permissão de CORS, que a API nunca dá.
func doApp(r *http.Request) bool { return r.Header.Get("X-Lilica-Cliente") == "android" }

type respostaSessao struct {
	Token string `json:"token,omitempty"`
}

// ResponderSessao entrega o token de uma sessão nova: no corpo para o APK, e só
// no cookie para a web.
func (s *Servico) ResponderSessao(w http.ResponseWriter, r *http.Request, token string) error {
	w.Header().Set("Cache-Control", "no-store")
	if doApp(r) {
		return web.Responder(w, http.StatusCreated, respostaSessao{Token: token})
	}
	s.gravarCookie(w, token, int(duracaoSessao.Seconds()))
	return web.Responder(w, http.StatusCreated, respostaSessao{})
}

// gravarCookie com duracao negativa apaga o cookie.
func (s *Servico) gravarCookie(w http.ResponseWriter, token string, duracao int) {
	http.SetCookie(w, &http.Cookie{
		Name:     nomeDoCookie,
		Value:    token,
		Path:     "/",
		MaxAge:   duracao,
		HttpOnly: true,
		Secure:   s.cookieSeguro,
		SameSite: http.SameSiteStrictMode,
	})
}

func (s *Servico) deleteSessao(w http.ResponseWriter, r *http.Request) error {
	if err := repository.New(s.pool).RevogarSessao(r.Context(), Atual(r.Context()).Sessao); err != nil {
		return err
	}
	if _, doCookie := tokenDe(r); doCookie {
		s.gravarCookie(w, "", -1)
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

type respostaEu struct {
	Usuario       respostaUsuario                    `json:"usuario"`
	TermoAceitoEm *time.Time                         `json:"termo_aceito_em"`
	Pacientes     []repository.PacientesDoUsuarioRow `json:"pacientes"`
}

type respostaUsuario struct {
	ID       uuid.UUID `json:"id"`
	Nome     string    `json:"nome"`
	Telefone string    `json:"telefone"`
}

func (s *Servico) getEu(w http.ResponseWriter, r *http.Request) error {
	usuario := Atual(r.Context())
	pacientes, err := repository.New(s.pool).PacientesDoUsuario(r.Context(), usuario.ID)
	if err != nil {
		return err
	}
	resposta := respostaEu{
		Usuario:   respostaUsuario{ID: usuario.ID, Nome: usuario.Nome, Telefone: usuario.Telefone},
		Pacientes: pacientes,
	}
	if usuario.TermoAceitoEm != nil {
		aceite := usuario.TermoAceitoEm.UTC()
		resposta.TermoAceitoEm = &aceite
	}
	w.Header().Set("Cache-Control", "no-store")
	return web.Responder(w, http.StatusOK, resposta)
}

func (s *Servico) postTermo(w http.ResponseWriter, r *http.Request) error {
	err := repository.New(s.pool).AceitarTermo(r.Context(), repository.AceitarTermoParams{
		ID:    Atual(r.Context()).ID,
		Agora: s.agora(),
	})
	if err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
