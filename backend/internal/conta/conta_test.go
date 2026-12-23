package conta

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	telefoneTeste = "+5500000000000"
	senhaTeste    = "senha-ficticia"
	origemTeste   = "https://lilica.example"
)

// ambiente é a API da conta montada como a montagem faz, com o relógio na mão do teste.
type ambiente struct {
	t       *testing.T
	pool    *pgxpool.Pool
	servico *Servico
	api     http.Handler
	log     *bytes.Buffer
	usuario uuid.UUID
}

func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	s := Novo(pool, config.Config{URLPublica: origemTeste + "/", CookieSeguro: true})
	mux := http.NewServeMux()
	for _, rota := range s.Rotas() {
		if !rota.Publica {
			protegida := s.Autenticar(adaptarTeste(rota))
			rota.Handler = func(w http.ResponseWriter, r *http.Request) error {
				protegida.ServeHTTP(w, r)
				return nil
			}
		}
		rota.Montar(mux)
	}
	registro := &bytes.Buffer{}
	a := &ambiente{
		t: t, pool: pool, servico: s, log: registro,
		api: web.Registrar(slog.New(slog.NewJSONHandler(registro, nil)), mux),
	}
	a.usuario = a.criarUsuario(telefoneTeste)
	return a
}

func adaptarTeste(rota web.Rota) http.Handler {
	mux := http.NewServeMux()
	rota.Montar(mux)
	return mux
}

func (a *ambiente) criarUsuario(telefone string) uuid.UUID {
	a.t.Helper()
	hash, err := credencial.GerarHash(senhaTeste)
	if err != nil {
		a.t.Fatal(err)
	}
	var id uuid.UUID
	err = a.pool.QueryRow(context.Background(),
		`INSERT INTO usuarios (nome, telefone, senha_hash) VALUES ('Pessoa Fictícia', $1, $2) RETURNING id`,
		telefone, hash).Scan(&id)
	if err != nil {
		a.t.Fatal(err)
	}
	return id
}

type opcao func(*http.Request)

func cabecalho(nome, valor string) opcao {
	return func(r *http.Request) { r.Header.Set(nome, valor) }
}

func comCookie(c *http.Cookie) opcao { return func(r *http.Request) { r.AddCookie(c) } }

func portador(token string) opcao { return cabecalho("Authorization", "Bearer "+token) }

func (a *ambiente) pedir(metodo, caminho, corpo string, opcoes ...opcao) *httptest.ResponseRecorder {
	r := httptest.NewRequest(metodo, caminho, strings.NewReader(corpo))
	for _, o := range opcoes {
		o(r)
	}
	w := httptest.NewRecorder()
	a.api.ServeHTTP(w, r)
	return w
}

func (a *ambiente) entrar(telefone, senha string, opcoes ...opcao) *httptest.ResponseRecorder {
	corpo, _ := json.Marshal(map[string]string{"telefone": telefone, "senha": senha})
	return a.pedir("POST", "/api/sessoes", string(corpo), opcoes...)
}

func (a *ambiente) cookieDeLogin() *http.Cookie {
	a.t.Helper()
	w := a.entrar(telefoneTeste, senhaTeste)
	cookies := w.Result().Cookies()
	if len(cookies) != 1 {
		a.t.Fatalf("login web: status %d, %d cookies, quero 1", w.Code, len(cookies))
	}
	return cookies[0]
}

func (a *ambiente) tokenDeLogin() string {
	a.t.Helper()
	w := a.entrar(telefoneTeste, senhaTeste, cabecalho("X-Lilica-Cliente", "android"))
	var corpo struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil || corpo.Token == "" {
		a.t.Fatalf("login do app sem token: status %d", w.Code)
	}
	return corpo.Token
}

func exigir(t *testing.T, w *httptest.ResponseRecorder, status int, codigo string) {
	t.Helper()
	var corpo struct {
		Codigo string `json:"codigo"`
	}
	if codigo != "" {
		if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
			t.Fatalf("corpo não é JSON: %q", w.Body)
		}
	}
	if w.Code != status || corpo.Codigo != codigo {
		t.Fatalf("veio %d %q, quero %d %q", w.Code, corpo.Codigo, status, codigo)
	}
}

// RF-01: na web o token mora só no cookie, e o banco só tem o hash.
func TestLoginWeb(t *testing.T) {
	a := novoAmbiente(t)
	w := a.entrar("(00) 00000-0000", senhaTeste, cabecalho("Origin", origemTeste))
	if w.Code != http.StatusCreated {
		t.Fatalf("status %d, quero 201", w.Code)
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("%d cookies, quero 1", len(cookies))
	}
	c := cookies[0]
	if c.Name != "lilica_sessao" || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" {
		t.Fatalf("atributos do cookie: %+v", c)
	}
	if c.MaxAge != 90*24*60*60 {
		t.Fatalf("Max-Age %d, quero 90 dias", c.MaxAge)
	}
	if c.Value == "" || strings.TrimSpace(w.Body.String()) != "{}" {
		t.Fatal("o corpo traz o token")
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("resposta de login sem no-store")
	}

	var guardado []byte
	if err := a.pool.QueryRow(context.Background(), `SELECT token_hash FROM sessoes`).Scan(&guardado); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(guardado, credencial.HashDoToken(c.Value)) {
		t.Fatal("o banco não guarda o hash do token")
	}
	exigir(t, a.pedir("GET", "/api/eu", "", comCookie(c)), http.StatusOK, "")
	for _, segredo := range []string{c.Value, "0000000000", "Fictícia"} {
		if strings.Contains(a.log.String(), segredo) {
			t.Fatal("o log traz token, telefone ou nome")
		}
	}
}

// RF-01: no APK o token vai no corpo, e a sessão vale por Authorization.
func TestLoginApp(t *testing.T) {
	a := novoAmbiente(t)
	w := a.entrar(telefoneTeste, senhaTeste, cabecalho("X-Lilica-Cliente", "android"))
	if w.Code != http.StatusCreated || len(w.Result().Cookies()) != 0 {
		t.Fatalf("status %d com %d cookies, quero 201 sem cookie", w.Code, len(w.Result().Cookies()))
	}
	exigir(t, a.pedir("GET", "/api/eu", "", portador(a.tokenDeLogin())), http.StatusOK, "")
}

// RF-01: a resposta e o custo não dizem se o telefone tem conta.
func TestCredencialInvalida(t *testing.T) {
	a := novoAmbiente(t)
	var hashes []string
	original := a.servico.confere
	a.servico.confere = func(hash, senha string) bool {
		hashes = append(hashes, hash)
		return original(hash, senha)
	}
	semConta := a.entrar("+5500000000001", senhaTeste)
	senhaErrada := a.entrar(telefoneTeste, "outra-senha")
	exigir(t, semConta, http.StatusUnauthorized, "credencial_invalida")
	exigir(t, senhaErrada, http.StatusUnauthorized, "credencial_invalida")
	if semConta.Body.String() != senhaErrada.Body.String() {
		t.Fatal("os dois corpos são diferentes")
	}
	if len(hashes) != 2 {
		t.Fatalf("%d conferências de senha, quero 2", len(hashes))
	}
	parametros := func(hash string) string { return strings.Join(strings.Split(hash, "$")[:4], "$") }
	if parametros(hashes[0]) != parametros(hashes[1]) {
		t.Fatal("o hash do telefone sem conta tem outro custo")
	}
}

func TestEntradaDoLogin(t *testing.T) {
	a := novoAmbiente(t)
	for campo, corpo := range map[string]string{
		"telefone": `{"telefone":"abc","senha":"senha-ficticia"}`,
		"senha":    `{"telefone":"+5500000000000"}`,
		"aparelho": `{"telefone":"+5500000000000","senha":"senha-ficticia","aparelho":"a\u0000"}`,
		"papel":    `{"telefone":"+5500000000000","senha":"senha-ficticia","papel":"responsavel"}`,
	} {
		w := a.pedir("POST", "/api/sessoes", corpo)
		exigir(t, w, http.StatusUnprocessableEntity, "entrada_invalida")
		if !strings.Contains(w.Body.String(), `"detalhe":"`+campo+`"`) {
			t.Fatalf("detalhe errado para %s: %s", campo, w.Body)
		}
	}
}

// RF-01: dez falhas em 15 minutos bloqueiam, por telefone e por IP.
func TestMuitasTentativas(t *testing.T) {
	telefone := func(i int) string { return fmt.Sprintf("+55000000001%02d", i) }
	ip := func(i int) opcao { return cabecalho("X-Real-IP", fmt.Sprintf("192.0.2.%d", i+1)) }

	t.Run("por telefone", func(t *testing.T) {
		a := novoAmbiente(t)
		agora := time.Now()
		a.servico.agora = func() time.Time { return agora }
		for i := range 10 {
			exigir(t, a.entrar(telefoneTeste, "outra-senha", ip(i)), http.StatusUnauthorized, "credencial_invalida")
		}
		exigir(t, a.entrar(telefoneTeste, "outra-senha", ip(50)), http.StatusTooManyRequests, "muitas_tentativas")
		exigir(t, a.entrar(telefoneTeste, senhaTeste, ip(51)), http.StatusTooManyRequests, "muitas_tentativas")
		agora = agora.Add(15*time.Minute + time.Second)
		exigir(t, a.entrar(telefoneTeste, senhaTeste, ip(52)), http.StatusCreated, "")
	})
	t.Run("por IP", func(t *testing.T) {
		a := novoAmbiente(t)
		for i := range 10 {
			exigir(t, a.entrar(telefone(i), senhaTeste, ip(1)), http.StatusUnauthorized, "credencial_invalida")
		}
		exigir(t, a.entrar(telefone(10), senhaTeste, ip(1)), http.StatusTooManyRequests, "muitas_tentativas")
		exigir(t, a.entrar(telefoneTeste, senhaTeste, ip(2)), http.StatusCreated, "")
	})
	t.Run("login certo não conta", func(t *testing.T) {
		a := novoAmbiente(t)
		for range 12 {
			exigir(t, a.entrar(telefoneTeste, senhaTeste, ip(1)), http.StatusCreated, "")
		}
	})
	t.Run("em paralelo", func(t *testing.T) {
		a := novoAmbiente(t)
		var n int
		var trava sync.Mutex
		a.servico.confere = func(string, string) bool {
			trava.Lock()
			n++
			trava.Unlock()
			return false
		}
		var grupo sync.WaitGroup
		for range 40 {
			grupo.Go(func() { a.entrar(telefoneTeste, "outra-senha", ip(1)) })
		}
		grupo.Wait()
		if n != 10 {
			t.Fatalf("%d senhas conferidas, quero 10", n)
		}
	})
}

func TestLimiteTemTeto(t *testing.T) {
	l := novoLimite(3)
	agora := time.Now()
	for range maximoFalhas {
		if !l.reservar(agora, "alvo") {
			t.Fatal("bloqueou antes de dez falhas")
		}
	}
	for i := range 500 {
		l.reservar(agora.Add(time.Duration(i+1)*time.Millisecond), fmt.Sprint("outra-", i))
	}
	if len(l.falhas) > 3 {
		t.Fatalf("%d entradas, teto 3", len(l.falhas))
	}
	if l.reservar(agora.Add(time.Minute), "alvo") {
		t.Fatal("encher a memória liberou a chave bloqueada")
	}
}

func TestChaveDeIP(t *testing.T) {
	chave := func(real, remoto string) string {
		r := httptest.NewRequest("POST", "/", nil)
		r.RemoteAddr = remoto
		if real != "" {
			r.Header.Set("X-Real-IP", real)
		}
		return chaveIP(r)
	}
	if chave("2001:db8::1", "") != chave("2001:db8::ffff:2", "") {
		t.Fatal("dois endereços do mesmo /64 têm chaves diferentes")
	}
	if chave("2001:db8:0:1::1", "") == chave("2001:db8:0:2::1", "") {
		t.Fatal("dois /64 têm a mesma chave")
	}
	if chave("::ffff:192.0.2.1", "") != chave("192.0.2.1", "") {
		t.Fatal("IPv4 mapeado tem outra chave")
	}
	if chave("", "192.0.2.9:1234") != chave("192.0.2.9", "") {
		t.Fatal("sem o cabeçalho, vale o endereço da conexão")
	}
}

// RF-01: a sessão vale 90 dias.
func TestSessaoVencida(t *testing.T) {
	a := novoAmbiente(t)
	token := a.tokenDeLogin()
	inicio := time.Now()
	a.servico.agora = func() time.Time { return inicio.Add(89 * 24 * time.Hour) }
	exigir(t, a.pedir("GET", "/api/eu", "", portador(token)), http.StatusOK, "")
	a.servico.agora = func() time.Time { return inicio.Add(91 * 24 * time.Hour) }
	exigir(t, a.pedir("GET", "/api/eu", "", portador(token)), http.StatusUnauthorized, "nao_autenticado")
}

func TestSemSessao(t *testing.T) {
	a := novoAmbiente(t)
	cookie := a.cookieDeLogin()
	exigir(t, a.pedir("GET", "/api/eu", ""), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.pedir("GET", "/api/eu", "", portador("inventado")), http.StatusUnauthorized, "nao_autenticado")
	// Authorization presente decide sozinho: o cookie não socorre um token ruim.
	exigir(t, a.pedir("GET", "/api/eu", "", portador("inventado"), comCookie(cookie)), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.pedir("GET", "/api/eu", "", cabecalho("Authorization", "Basic x")), http.StatusUnauthorized, "nao_autenticado")
}

// RF-01: sair encerra a sessão no servidor, e só ela.
func TestSair(t *testing.T) {
	a := novoAmbiente(t)
	cookie, outra := a.cookieDeLogin(), a.tokenDeLogin()
	w := a.pedir("DELETE", "/api/sessoes/atual", "", comCookie(cookie), cabecalho("Origin", origemTeste))
	exigir(t, w, http.StatusNoContent, "")
	if c := w.Result().Cookies(); len(c) != 1 || c[0].Name != cookie.Name || c[0].MaxAge >= 0 || c[0].Value != "" {
		t.Fatalf("sair não apaga o cookie: %+v", c)
	}
	exigir(t, a.pedir("GET", "/api/eu", "", comCookie(cookie)), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.pedir("GET", "/api/eu", "", portador(outra)), http.StatusOK, "")
}

func TestEncerrarSessoes(t *testing.T) {
	a := novoAmbiente(t)
	dela, outraDela := a.tokenDeLogin(), a.tokenDeLogin()
	vizinha := a.criarUsuario("+5500000000002")
	var alheia string
	err := banco.EmTransacao(context.Background(), a.pool, func(tx pgx.Tx) (err error) {
		if alheia, err = a.servico.AbrirSessao(context.Background(), tx, vizinha, "web"); err != nil {
			return err
		}
		return EncerrarSessoes(context.Background(), tx, a.usuario)
	})
	if err != nil {
		t.Fatal(err)
	}
	exigir(t, a.pedir("GET", "/api/eu", "", portador(dela)), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.pedir("GET", "/api/eu", "", portador(outraDela)), http.StatusUnauthorized, "nao_autenticado")
	exigir(t, a.pedir("GET", "/api/eu", "", portador(alheia)), http.StatusOK, "")
}

// RF-26: login com a senha antiga não abre sessão depois da redefinição.
func TestSenhaTrocadaDuranteOLogin(t *testing.T) {
	a := novoAmbiente(t)
	original := a.servico.confere
	a.servico.confere = func(hash, senha string) bool {
		certo := original(hash, senha)
		if _, err := a.pool.Exec(context.Background(), `UPDATE usuarios SET senha_hash = 'trocada' WHERE id = $1`, a.usuario); err != nil {
			t.Error(err)
		}
		return certo
	}
	exigir(t, a.entrar(telefoneTeste, senhaTeste), http.StatusUnauthorized, "credencial_invalida")
}

// RF-01: o cookie não serve a pedido que nasceu em outro site.
func TestOrigem(t *testing.T) {
	a := novoAmbiente(t)
	cookie := a.cookieDeLogin()
	const alheia = "https://outro.example"
	termo := func(opcoes ...opcao) *httptest.ResponseRecorder {
		return a.pedir("POST", "/api/eu/termo", "", opcoes...)
	}
	exigir(t, termo(comCookie(cookie), cabecalho("Origin", alheia)), http.StatusForbidden, "origem_recusada")
	exigir(t, termo(comCookie(cookie), cabecalho("Origin", "null")), http.StatusForbidden, "origem_recusada")
	exigir(t, termo(comCookie(cookie), cabecalho("Sec-Fetch-Site", "cross-site")), http.StatusForbidden, "origem_recusada")
	// Sem isto, outro site poderia abrir no navegador a sessão de uma conta dele.
	exigir(t, a.entrar(telefoneTeste, senhaTeste, cabecalho("Origin", alheia)), http.StatusForbidden, "origem_recusada")

	exigir(t, termo(comCookie(cookie), cabecalho("Origin", origemTeste)), http.StatusNoContent, "")
	exigir(t, termo(portador(a.tokenDeLogin()), cabecalho("Origin", alheia)), http.StatusNoContent, "")
}

// RF-01: o termo começa pendente, e o aceite grava a hora uma vez.
func TestTermo(t *testing.T) {
	a := novoAmbiente(t)
	token := a.tokenDeLogin()
	termo := func() *time.Time {
		t.Helper()
		w := a.pedir("GET", "/api/eu", "", portador(token))
		exigir(t, w, http.StatusOK, "")
		var corpo map[string]json.RawMessage
		if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
			t.Fatal(err)
		}
		bruto, existe := corpo["termo_aceito_em"]
		if !existe {
			t.Fatal("GET /api/eu sem termo_aceito_em")
		}
		var hora *time.Time
		if err := json.Unmarshal(bruto, &hora); err != nil {
			t.Fatal(err)
		}
		return hora
	}
	if termo() != nil {
		t.Fatal("o termo nasce aceito")
	}
	aceite := time.Now().UTC().Truncate(time.Second)
	a.servico.agora = func() time.Time { return aceite }
	exigir(t, a.pedir("POST", "/api/eu/termo", "", portador(token)), http.StatusNoContent, "")
	a.servico.agora = func() time.Time { return aceite.Add(time.Hour) }
	exigir(t, a.pedir("POST", "/api/eu/termo", "", portador(token)), http.StatusNoContent, "")
	if hora := termo(); hora == nil || !hora.Equal(aceite) {
		t.Fatalf("hora do aceite %v, quero %v", hora, aceite)
	}
}

// RF-01: GET /api/eu traz só o paciente com vínculo ativo, com o papel.
func TestEuPacientes(t *testing.T) {
	a := novoAmbiente(t)
	token := a.tokenDeLogin()
	familia, antiga := testebanco.Familia(t, a.pool), testebanco.Familia(t, a.pool)
	testebanco.Familia(t, a.pool)
	_, err := a.pool.Exec(context.Background(), `INSERT INTO membros (paciente_id, usuario_id, papel, situacao)
		VALUES ($1, $3, 'cuidadora', 'ativo'), ($2, $3, 'cuidadora', 'removido')`,
		familia.Paciente, antiga.Paciente, a.usuario)
	if err != nil {
		t.Fatal(err)
	}
	var corpo struct {
		Usuario struct {
			ID uuid.UUID `json:"id"`
		} `json:"usuario"`
		Pacientes []struct {
			ID    uuid.UUID `json:"id"`
			Papel string    `json:"papel"`
			Fuso  string    `json:"fuso"`
		} `json:"pacientes"`
	}
	if err := json.Unmarshal(a.pedir("GET", "/api/eu", "", portador(token)).Body.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	if corpo.Usuario.ID != a.usuario || len(corpo.Pacientes) != 1 ||
		corpo.Pacientes[0].ID != familia.Paciente || corpo.Pacientes[0].Papel != "cuidadora" ||
		corpo.Pacientes[0].Fuso != "America/Sao_Paulo" {
		t.Fatalf("resposta errada: %+v", corpo)
	}
}

// Só o login é público. As outras exigem sessão, e a montagem lê isso da rota.
func TestAcessoDeclarado(t *testing.T) {
	a := novoAmbiente(t)
	for _, rota := range a.servico.Rotas() {
		login := rota.Metodo == "POST" && rota.Padrao == "/api/sessoes"
		logado := len(rota.Papeis) == 1 && rota.Papeis[0] == web.Logado
		if rota.Publica != login || logado == login {
			t.Errorf("%s %s: publica %v, papeis %v", rota.Metodo, rota.Padrao, rota.Publica, rota.Papeis)
		}
	}
}

func TestLimiteCheioGuardaAsChavesDoPedido(t *testing.T) {
	l := novoLimite(3)
	agora := time.Now()
	for range 2 {
		for _, chave := range []string{"a", "b", "c"} {
			l.reservar(agora, chave)
		}
	}
	l.reservar(agora, "tel:novo", "ip:novo")
	if len(l.falhas["tel:novo"]) != 1 || len(l.falhas["ip:novo"]) != 1 {
		t.Fatalf("a falha do pedido sumiu: %v", l.falhas)
	}
}

func TestConferirSenha(t *testing.T) {
	a := novoAmbiente(t)
	pedido := httptest.NewRequest(http.MethodDelete, "/", nil)
	pedido = pedido.WithContext(context.WithValue(pedido.Context(), chaveUsuario{}, Usuario{ID: a.usuario, Telefone: telefoneTeste}))
	if err := a.servico.ConferirSenha(pedido, senhaTeste); err != nil {
		t.Fatalf("senha certa: %v", err)
	}
	for range maximoFalhas {
		if err := a.servico.ConferirSenha(pedido, "senha-errada"); err == nil || err.Error() != "credencial_invalida" {
			t.Fatalf("senha errada: %v", err)
		}
	}
	if err := a.servico.ConferirSenha(pedido, senhaTeste); err == nil || err.Error() != "muitas_tentativas" {
		t.Fatalf("depois de dez falhas: %v", err)
	}
	if w := a.entrar(telefoneTeste, senhaTeste); w.Code != http.StatusTooManyRequests {
		t.Fatalf("o login não divide a conta de falhas: %d", w.Code)
	}
}
