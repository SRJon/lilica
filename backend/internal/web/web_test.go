package web

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"
)

type entradaTeste struct {
	Nome string `json:"nome"`
}

func montar(logger *slog.Logger, rotas ...Rota) http.Handler {
	mux := http.NewServeMux()
	for _, rt := range rotas {
		rt.Montar(mux)
	}
	return Registrar(logger, mux)
}

func novoLog() (*slog.Logger, *bytes.Buffer) {
	var buf bytes.Buffer
	return slog.New(slog.NewJSONHandler(&buf, nil)), &buf
}

func receberEntrada(w http.ResponseWriter, r *http.Request) error {
	var e entradaTeste
	if err := LerJSON(r, &e); err != nil {
		return err
	}
	return Responder(w, http.StatusOK, e)
}

func rotaEntrada() Rota {
	return Rota{Metodo: "POST", Padrao: "/api/teste/{paciente}", Handler: receberEntrada}
}

func pedir(h http.Handler, metodo, alvo, corpo string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(metodo, alvo, strings.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func lerErro(t *testing.T, rec *httptest.ResponseRecorder) corpoErro {
	t.Helper()
	var c corpoErro
	if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
		t.Fatalf("corpo de erro inválido: %v (%q)", err, rec.Body.String())
	}
	return c
}

// Base HTTP: não é RF próprio. Cada teste trava uma regra da forma comum.

func TestChaveDesconhecida(t *testing.T) {
	logger, _ := novoLog()
	h := montar(logger, rotaEntrada())

	rec := pedir(h, "POST", "/api/teste/p1", `{"nome":"ok","extra":1}`)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, quer 422", rec.Code)
	}
	c := lerErro(t, rec)
	if c.Codigo != "entrada_invalida" {
		t.Errorf("codigo = %q, quer entrada_invalida", c.Codigo)
	}
	if c.Detalhe != "extra" {
		t.Errorf("detalhe = %q, quer o nome da chave: extra", c.Detalhe)
	}
}

func TestCorpoGrande(t *testing.T) {
	logger, _ := novoLog()
	h := montar(logger, rotaEntrada())

	corpo := `{"nome":"` + strings.Repeat("a", 64<<10) + `"}`
	rec := pedir(h, "POST", "/api/teste/p1", corpo)

	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, quer 413", rec.Code)
	}
}

func TestErroInterno(t *testing.T) {
	logger, _ := novoLog()
	h := montar(logger, Rota{
		Metodo:  "GET",
		Padrao:  "/api/falha",
		Handler: func(w http.ResponseWriter, r *http.Request) error { return errors.New("segredo123 na linha do banco") },
	})

	rec := pedir(h, "GET", "/api/falha", "")

	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, quer 500", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "segredo123") {
		t.Errorf("resposta vazou o texto do erro: %s", rec.Body.String())
	}
	if c := lerErro(t, rec); c.Mensagem != "Erro interno." {
		t.Errorf("mensagem = %q, quer a genérica", c.Mensagem)
	}
}

func TestPanico(t *testing.T) {
	logger, _ := novoLog()
	h := montar(logger,
		Rota{Metodo: "GET", Padrao: "/api/panico", Handler: func(w http.ResponseWriter, r *http.Request) error {
			panic("boom")
		}},
		Rota{Metodo: "GET", Padrao: "/api/ok", Handler: func(w http.ResponseWriter, r *http.Request) error {
			return Responder(w, http.StatusOK, map[string]string{"ok": "sim"})
		}},
	)

	rec := pedir(h, "GET", "/api/panico", "")
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("pânico: status = %d, quer 500", rec.Code)
	}

	// O servidor segue de pé: a próxima requisição responde normal.
	rec = pedir(h, "GET", "/api/ok", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("depois do pânico: status = %d, quer 200", rec.Code)
	}
}

func TestLogSemConteudo(t *testing.T) {
	logger, buf := novoLog()
	h := montar(logger, rotaEntrada())

	rec := pedir(h, "POST", "/api/teste/11111111-2222-3333-4444-555555555555?paciente=secreto", `{"nome":"Maria Dipirona"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, quer 200", rec.Code)
	}

	log := buf.String()
	for _, quer := range []string{`"metodo":"POST"`, `"rota":"POST /api/teste/{paciente}"`, `"status":200`, `"duracao_ms"`} {
		if !strings.Contains(log, quer) {
			t.Errorf("log sem %s: %s", quer, log)
		}
	}
	for _, proibido := range []string{"Maria", "Dipirona", "secreto", "11111111", "2222-3333"} {
		if strings.Contains(log, proibido) {
			t.Errorf("log vazou %q: %s", proibido, log)
		}
	}
}

// rotaPara monta uma rota que lê o corpo como T e responde 200 quando a leitura passa.
func rotaPara[T any]() Rota {
	return Rota{Metodo: "POST", Padrao: "/api/campos", Handler: func(w http.ResponseWriter, r *http.Request) error {
		var v T
		if err := LerJSON(r, &v); err != nil {
			return err
		}
		return Responder(w, http.StatusOK, map[string]string{"ok": "sim"})
	}}
}

// Campo com tipo próprio: o erro sai com o nome do campo, nunca com o valor enviado.

func TestCampoUUIDInvalido(t *testing.T) {
	type entrada struct {
		ID uuid.UUID `json:"id"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	rec := pedir(h, "POST", "/api/campos", `{"id":"valorSecreto999"}`)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, quer 422", rec.Code)
	}
	if c := lerErro(t, rec); c.Detalhe != "id" {
		t.Errorf("detalhe = %q, quer id", c.Detalhe)
	}
	if strings.Contains(rec.Body.String(), "valorSecreto999") {
		t.Errorf("resposta ecoou o valor enviado: %s", rec.Body.String())
	}
}

func TestCampoDecimalQuantidade(t *testing.T) {
	type entrada struct {
		Quantidade decimal.Decimal  `json:"quantidade"`
		Opcional   *decimal.Decimal `json:"opcional"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	casos := []struct {
		nome  string
		corpo string
		quer  int
		campo string
	}{
		{"numero sem aspas", `{"quantidade":0.5}`, http.StatusUnprocessableEntity, "quantidade"},
		{"texto invalido", `{"quantidade":"abc"}`, http.StatusUnprocessableEntity, "quantidade"},
		{"texto valido", `{"quantidade":"0.5"}`, http.StatusOK, ""},
		{"tres casas", `{"quantidade":"0.125"}`, http.StatusOK, ""},
		{"quarta casa", `{"quantidade":"0.1255"}`, http.StatusUnprocessableEntity, "quantidade"},
		{"expoente", `{"quantidade":"1e900000000"}`, http.StatusUnprocessableEntity, "quantidade"},
		{"nao cabe no banco", `{"quantidade":"1234567890"}`, http.StatusUnprocessableEntity, "quantidade"},
		{"ponteiro null aceito", `{"quantidade":"1","opcional":null}`, http.StatusOK, ""},
		{"ponteiro com numero", `{"quantidade":"1","opcional":2}`, http.StatusUnprocessableEntity, "opcional"},
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			rec := pedir(h, "POST", "/api/campos", c.corpo)
			if rec.Code != c.quer {
				t.Fatalf("status = %d, quer %d (%s)", rec.Code, c.quer, rec.Body.String())
			}
			if c.campo != "" {
				if got := lerErro(t, rec).Detalhe; got != c.campo {
					t.Errorf("detalhe = %q, quer %q", got, c.campo)
				}
			}
		})
	}
}

func TestCampoInstanteInvalido(t *testing.T) {
	type entrada struct {
		OcorridoEm time.Time `json:"ocorrido_em"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	rec := pedir(h, "POST", "/api/campos", `{"ocorrido_em":"ontem"}`)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, quer 422", rec.Code)
	}
	if c := lerErro(t, rec); c.Detalhe != "ocorrido_em" {
		t.Errorf("detalhe = %q, quer ocorrido_em", c.Detalhe)
	}
}

func TestCampoAninhadoDaFora(t *testing.T) {
	type interno struct {
		ID uuid.UUID `json:"id"`
	}
	type entrada struct {
		Pessoa interno `json:"pessoa"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	rec := pedir(h, "POST", "/api/campos", `{"pessoa":{"id":"valorSecreto999"}}`)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, quer 422", rec.Code)
	}
	if c := lerErro(t, rec); c.Detalhe != "pessoa" {
		t.Errorf("detalhe = %q, quer o campo de fora: pessoa", c.Detalhe)
	}
	if strings.Contains(rec.Body.String(), "valorSecreto999") {
		t.Errorf("resposta ecoou o valor enviado: %s", rec.Body.String())
	}
}

func TestCorpoNull(t *testing.T) {
	type entrada struct {
		Nome string `json:"nome"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	rec := pedir(h, "POST", "/api/campos", `null`)

	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, quer 422", rec.Code)
	}
	if c := lerErro(t, rec); c.Detalhe != "corpo" {
		t.Errorf("detalhe = %q, quer corpo", c.Detalhe)
	}
}

// Padrão no log com middleware: o Registrar lê o padrão que o mux casou, mesmo se o
// request trocado pelo middleware for outro.
func TestLogPadraoComMiddleware(t *testing.T) {
	logger, buf := novoLog()
	mux := http.NewServeMux()
	Rota{Metodo: "GET", Padrao: "/api/pacientes/{paciente}", Handler: func(w http.ResponseWriter, r *http.Request) error {
		return Responder(w, http.StatusOK, map[string]string{"ok": "sim"})
	}}.Montar(mux)
	meio := func(proximo http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			proximo.ServeHTTP(w, r.WithContext(r.Context()))
		})
	}
	h := Registrar(logger, meio(mux))

	rec := pedir(h, "GET", "/api/pacientes/abc-123", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, quer 200", rec.Code)
	}
	log := buf.String()
	if !strings.Contains(log, `"rota":"GET /api/pacientes/{paciente}"`) {
		t.Errorf("log sem o padrão casado: %s", log)
	}
	if strings.Contains(log, "abc-123") {
		t.Errorf("log vazou o caminho recebido: %s", log)
	}
}

func TestChaveEmOutraCaixaEEmbutido(t *testing.T) {
	type Base struct {
		Quantidade decimal.Decimal `json:"quantidade"`
	}
	type entrada struct {
		Base
		Itens []Base `json:"itens"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	casos := []struct {
		nome, corpo, campo string
		quer               int
	}{
		{"caixa diferente", `{"QUANTIDADE":0.5}`, "QUANTIDADE", http.StatusUnprocessableEntity},
		{"caixa diferente dentro da lista", `{"itens":[{"Quantidade":0.5}]}`, "itens", http.StatusUnprocessableEntity},
		{"numero no embutido", `{"quantidade":0.5}`, "quantidade", http.StatusUnprocessableEntity},
		{"embutido valido", `{"quantidade":"0.5","itens":[{"quantidade":"1"}]}`, "", http.StatusOK},
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			rec := pedir(h, "POST", "/api/campos", c.corpo)
			if rec.Code != c.quer {
				t.Fatalf("status = %d, quer %d (%s)", rec.Code, c.quer, rec.Body.String())
			}
			if c.campo != "" {
				if got := lerErro(t, rec).Detalhe; got != c.campo {
					t.Errorf("detalhe = %q, quer %q", got, c.campo)
				}
			}
		})
	}
}

func TestCaractereNulo(t *testing.T) {
	type entrada struct {
		Texto string `json:"texto"`
	}
	logger, _ := novoLog()
	h := montar(logger, rotaPara[entrada]())

	rec := pedir(h, "POST", "/api/campos", `{"texto":"a\u0000b"}`)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, quer 422", rec.Code)
	}
	if got := lerErro(t, rec).Detalhe; got != "texto" {
		t.Errorf("detalhe = %q, quer texto", got)
	}
	// Barra escapada seguida de u0000 é texto comum.
	if rec := pedir(h, "POST", "/api/campos", `{"texto":"a\\u0000b"}`); rec.Code != http.StatusOK {
		t.Errorf("texto comum: status = %d, quer 200", rec.Code)
	}
}

type erroDeBanco struct{}

func (erroDeBanco) Error() string    { return "segredo123" }
func (erroDeBanco) SQLState() string { return "23505" }

func TestTipoDoErroEnvolvido(t *testing.T) {
	got := tipoDoErro(fmt.Errorf("gravar: %w", fmt.Errorf("inserir: %w", erroDeBanco{})))
	if got != "web.erroDeBanco 23505" {
		t.Errorf("tipo = %q", got)
	}
}

func TestLerObjeto(t *testing.T) {
	var destino struct {
		Comeu string `json:"comeu"`
	}
	if err := LerObjeto([]byte(`{"comeu":"tudo"}`), &destino); err != nil || destino.Comeu != "tudo" {
		t.Fatalf("objeto válido: %v, %+v", err, destino)
	}
	for corpo, campo := range map[string]string{
		`{"Comeu":"nada"}`:           "Comeu",
		`{"comeu":"nada","extra":1}`: "extra",
		`{"comeu":1}`:                "comeu",
		`null`:                       "corpo",
		``:                           "corpo",
		`{"comeu":"nada"} {}`:        "corpo",
	} {
		var falha *erroAPI
		if err := LerObjeto([]byte(corpo), &destino); !errors.As(err, &falha) || falha.detalhe != campo {
			t.Errorf("%s: %v, quer 422 com %q", corpo, err, campo)
		}
	}
}
