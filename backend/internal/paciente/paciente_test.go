package paciente

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// api monta as rotas do paciente atrás da sessão e do Proteger de verdade.
func api(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, s.Autenticar(acesso.Proteger(pool, rota)))
	}
	return mux
}

func sessao(t *testing.T, pool *pgxpool.Pool, usuario uuid.UUID) string {
	t.Helper()
	token := uuid.NewString()
	_, err := pool.Exec(t.Context(),
		`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func pedir(t *testing.T, pool *pgxpool.Pool, h http.Handler, metodo string, usuario, paciente uuid.UUID, corpo string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(metodo, "/api/pacientes/"+paciente.String(), strings.NewReader(corpo))
	r.Header.Set("Authorization", "Bearer "+sessao(t, pool, usuario))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// conferirErro confere o status, o código e o campo do erro de entrada.
func conferirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var e struct{ Codigo, Detalhe string }
	_ = json.Unmarshal(w.Body.Bytes(), &e)
	if w.Code != status || e.Codigo != codigo || e.Detalhe != detalhe {
		t.Fatalf("resposta = %d %s, esperado %d %s %q", w.Code, w.Body, status, codigo, detalhe)
	}
}

// corpoPadrao é um PUT válido. Cada teste muda só o campo que quer testar.
func corpoPadrao(mudar func(m map[string]any)) string {
	m := map[string]any{
		"nome":        "Dona Lúcia",
		"nascimento":  "1940-05-10",
		"alergias":    "Dipirona",
		"fuso":        "America/Manaus",
		"hora_resumo": "07:30",
	}
	if mudar != nil {
		mudar(m)
	}
	b, _ := json.Marshal(m)
	return string(b)
}

// dadosLidos decodifica a resposta de GET e de PUT.
type dadosLidos struct {
	ID         string  `json:"id"`
	Nome       string  `json:"nome"`
	Nascimento *string `json:"nascimento"`
	Alergias   string  `json:"alergias"`
	Fuso       string  `json:"fuso"`
	HoraResumo string  `json:"hora_resumo"`
}

func lerDados(t *testing.T, w *httptest.ResponseRecorder) dadosLidos {
	t.Helper()
	if w.Code != http.StatusOK {
		t.Fatalf("resposta = %d %s, esperado 200", w.Code, w.Body)
	}
	var d dadosLidos
	if err := json.Unmarshal(w.Body.Bytes(), &d); err != nil {
		t.Fatal(err)
	}
	return d
}

// RF-02
func TestLer(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(t, pool)
	if _, err := pool.Exec(t.Context(),
		`UPDATE pacientes SET alergias = 'Dipirona', fuso = 'America/Manaus', hora_resumo = '07:30', nascimento = '1940-05-10' WHERE id = $1`,
		f.Paciente); err != nil {
		t.Fatal(err)
	}
	for _, usuario := range []uuid.UUID{f.Responsavel, f.Cuidadoras[0]} {
		w := pedir(t, pool, h, http.MethodGet, usuario, f.Paciente, "")
		d := lerDados(t, w)
		if d.Nome != "Pessoa Fictícia" || d.Alergias != "Dipirona" || d.Fuso != "America/Manaus" || d.HoraResumo != "07:30" {
			t.Errorf("dados = %+v", d)
		}
		if d.Nascimento == nil || *d.Nascimento != "1940-05-10" {
			t.Errorf("nascimento = %v", d.Nascimento)
		}
	}
}

// RF-02
func TestAlterar(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(t, pool)
	w := pedir(t, pool, h, http.MethodPut, f.Responsavel, f.Paciente, corpoPadrao(nil))
	lerDados(t, w)
	d := lerDados(t, pedir(t, pool, h, http.MethodGet, f.Responsavel, f.Paciente, ""))
	if d.Nome != "Dona Lúcia" || d.Alergias != "Dipirona" || d.Fuso != "America/Manaus" || d.HoraResumo != "07:30" {
		t.Errorf("GET depois do PUT = %+v", d)
	}
	if d.Nascimento == nil || *d.Nascimento != "1940-05-10" {
		t.Errorf("nascimento depois do PUT = %v", d.Nascimento)
	}
	// nascimento null é aceito e volta null
	w = pedir(t, pool, h, http.MethodPut, f.Responsavel, f.Paciente, corpoPadrao(func(m map[string]any) { m["nascimento"] = nil }))
	if d := lerDados(t, w); d.Nascimento != nil {
		t.Errorf("nascimento = %v, esperado null", *d.Nascimento)
	}
}

// RF-02
func TestCuidadoraNaoAltera(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(t, pool)
	conferirErro(t, pedir(t, pool, h, http.MethodPut, f.Cuidadoras[0], f.Paciente, corpoPadrao(nil)),
		http.StatusForbidden, "papel_insuficiente", "")
	if d := lerDados(t, pedir(t, pool, h, http.MethodGet, f.Responsavel, f.Paciente, "")); d.Nome != "Pessoa Fictícia" {
		t.Errorf("nome mudou para %q depois de 403", d.Nome)
	}
}

// RF-02
func TestFusoInvalido(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(t, pool)
	for _, fuso := range []string{"Marte/Base", "", "Local", "../../etc/passwd", strings.Repeat("A", 101)} {
		w := pedir(t, pool, h, http.MethodPut, f.Responsavel, f.Paciente, corpoPadrao(func(m map[string]any) { m["fuso"] = fuso }))
		conferirErro(t, w, http.StatusUnprocessableEntity, "entrada_invalida", "fuso")
	}
	if d := lerDados(t, pedir(t, pool, h, http.MethodGet, f.Responsavel, f.Paciente, "")); d.Fuso != "America/Sao_Paulo" {
		t.Errorf("fuso gravado = %q depois de 422", d.Fuso)
	}
}

// RF-02
func TestNomeVazio(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(t, pool)
	casos := map[string]func(m map[string]any){
		"vazio":    func(m map[string]any) { m["nome"] = "" },
		"espacos":  func(m map[string]any) { m["nome"] = "   \t" },
		"ausente":  func(m map[string]any) { delete(m, "nome") },
		"null":     func(m map[string]any) { m["nome"] = nil },
		"longo":    func(m map[string]any) { m["nome"] = strings.Repeat("a", 201) },
		"com nulo": func(m map[string]any) { m["nome"] = "a\u0000b" },
	}
	for nome, mudar := range casos {
		t.Run(nome, func(t *testing.T) {
			conferirErro(t, pedir(t, pool, h, http.MethodPut, f.Responsavel, f.Paciente, corpoPadrao(mudar)),
				http.StatusUnprocessableEntity, "entrada_invalida", "nome")
		})
	}
}

// RF-02
func TestEntradaInvalida(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	h := api(t, pool)
	casos := []struct {
		nome  string
		campo string
		mudar func(m map[string]any)
	}{
		{"alergias null", "alergias", func(m map[string]any) { m["alergias"] = nil }},
		{"alergias ausente", "alergias", func(m map[string]any) { delete(m, "alergias") }},
		{"alergias longa", "alergias", func(m map[string]any) { m["alergias"] = strings.Repeat("a", 2001) }},
		{"nascimento ausente", "nascimento", func(m map[string]any) { delete(m, "nascimento") }},
		{"nascimento formato", "nascimento", func(m map[string]any) { m["nascimento"] = "10/05/1940" }},
		{"nascimento inexistente", "nascimento", func(m map[string]any) { m["nascimento"] = "1940-02-30" }},
		{"nascimento ano zero", "nascimento", func(m map[string]any) { m["nascimento"] = "0000-01-01" }},
		{"nascimento numero", "nascimento", func(m map[string]any) { m["nascimento"] = 1940 }},
		{"hora ausente", "hora_resumo", func(m map[string]any) { delete(m, "hora_resumo") }},
		{"hora 24", "hora_resumo", func(m map[string]any) { m["hora_resumo"] = "24:00" }},
		{"hora sem zero", "hora_resumo", func(m map[string]any) { m["hora_resumo"] = "7:30" }},
		{"fuso ausente", "fuso", func(m map[string]any) { delete(m, "fuso") }},
		{"campo extra", "extra", func(m map[string]any) { m["extra"] = "x" }},
	}
	for _, c := range casos {
		t.Run(c.nome, func(t *testing.T) {
			conferirErro(t, pedir(t, pool, h, http.MethodPut, f.Responsavel, f.Paciente, corpoPadrao(c.mudar)),
				http.StatusUnprocessableEntity, "entrada_invalida", c.campo)
		})
	}
}
