package acesso

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	corpoNaoEncontrado = `{"codigo":"nao_encontrado","mensagem":"Não encontrado.","detalhe":""}`
	corpoSemPapel      = `{"codigo":"papel_insuficiente","mensagem":"Acesso negado.","detalhe":""}`
	corpoTermoPendente = `{"codigo":"termo_pendente","mensagem":"Acesso negado.","detalhe":""}`
)

// ambiente é uma API com rotas de teste atrás do Autenticar de verdade.
type ambiente struct {
	t       *testing.T
	pool    *pgxpool.Pool
	api     http.Handler
	log     *bytes.Buffer
	familia testebanco.FamiliaFicticia
	// recebidos guarda o Membro de cada pedido que chegou ao handler.
	recebidos []Membro
}

func novoAmbiente(t *testing.T) *ambiente {
	t.Helper()
	pool := testebanco.Novo(t)
	a := &ambiente{t: t, pool: pool, log: &bytes.Buffer{}, familia: testebanco.Familia(t, pool)}
	handler := func(w http.ResponseWriter, r *http.Request) error {
		a.recebidos = append(a.recebidos, Atual(r.Context()))
		w.WriteHeader(http.StatusNoContent)
		return nil
	}
	servico := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range []web.Rota{
		{Metodo: "GET", Padrao: "/api/pacientes/{paciente}", Papeis: []string{"responsavel", "cuidadora"}},
		{Metodo: "GET", Padrao: "/api/pacientes/{paciente}/exportacao", Papeis: []string{"responsavel"}},
		{Metodo: "POST", Padrao: "/api/pacientes/{paciente}/plantao/assumir", Papeis: []string{"cuidadora"}},
		{Metodo: "GET", Padrao: "/api/pacientes/{paciente}/esquecida"},
		{Metodo: "GET", Padrao: "/api/esquecida"},
		{Metodo: "GET", Padrao: "/api/eu", Papeis: []string{web.Logado}},
	} {
		rota.Handler = handler
		mux.Handle(rota.Metodo+" "+rota.Padrao, servico.Autenticar(Proteger(pool, rota)))
	}
	a.api = web.Registrar(slog.New(slog.NewJSONHandler(a.log, nil)), mux)
	return a
}

func (a *ambiente) executar(sql string, args ...any) {
	a.t.Helper()
	if _, err := a.pool.Exec(context.Background(), sql, args...); err != nil {
		a.t.Fatal(err)
	}
}

func (a *ambiente) sessao(usuario uuid.UUID) (token string) {
	a.t.Helper()
	token = uuid.NewString()
	a.executar(`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	return token
}

func (a *ambiente) pedir(usuario uuid.UUID, metodo, caminho string) *httptest.ResponseRecorder {
	a.t.Helper()
	r := httptest.NewRequest(metodo, caminho, nil)
	r.Header.Set("Authorization", "Bearer "+a.sessao(usuario))
	w := httptest.NewRecorder()
	a.api.ServeHTTP(w, r)
	return w
}

// negado confere o status, o corpo inteiro e que o handler não executou.
func (a *ambiente) negado(w *httptest.ResponseRecorder, status int, corpo string) {
	a.t.Helper()
	if w.Code != status || strings.TrimSpace(w.Body.String()) != corpo {
		a.t.Errorf("resposta = %d %s, esperado %d %s", w.Code, w.Body, status, corpo)
	}
	if len(a.recebidos) != 0 {
		a.t.Errorf("o handler executou para %+v", a.recebidos)
	}
}

func (a *ambiente) aceito(w *httptest.ResponseRecorder) {
	a.t.Helper()
	if w.Code != http.StatusNoContent || len(a.recebidos) == 0 {
		a.t.Fatalf("resposta = %d %s, esperado 204", w.Code, w.Body)
	}
}

func doPaciente(id uuid.UUID) string { return "/api/pacientes/" + id.String() }

// RF-02
func TestSemVinculo(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	for _, sufixo := range []string{"", "/exportacao"} {
		a.negado(a.pedir(outra.Responsavel, "GET", doPaciente(a.familia.Paciente)+sufixo), 404, corpoNaoEncontrado)
	}
	// Sem termo aceito, a resposta continua a mesma.
	a.executar(`UPDATE usuarios SET termo_aceito_em = NULL WHERE id = $1`, outra.Responsavel)
	a.negado(a.pedir(outra.Responsavel, "GET", doPaciente(a.familia.Paciente)), 404, corpoNaoEncontrado)
}

// RF-02
func TestPacienteInexistente(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	inexistente := a.pedir(a.familia.Responsavel, "GET", doPaciente(uuid.New()))
	a.negado(inexistente, 404, corpoNaoEncontrado)
	alheio := a.pedir(a.familia.Responsavel, "GET", doPaciente(outra.Paciente))
	if inexistente.Body.String() != alheio.Body.String() {
		t.Errorf("corpo do inexistente %s difere do alheio %s", inexistente.Body, alheio.Body)
	}
}

// RF-02: a remoção vale já na chamada seguinte.
func TestVinculoRemovido(t *testing.T) {
	a := novoAmbiente(t)
	cuidadora := a.familia.Cuidadoras[0]
	a.aceito(a.pedir(cuidadora, "GET", doPaciente(a.familia.Paciente)))
	a.recebidos = nil
	a.executar(`UPDATE membros SET situacao = 'removido' WHERE usuario_id = $1`, cuidadora)
	a.negado(a.pedir(cuidadora, "GET", doPaciente(a.familia.Paciente)), 404, corpoNaoEncontrado)
}

// RF-02
func TestIdMalFormado(t *testing.T) {
	a := novoAmbiente(t)
	for _, id := range []string{"1", "nao-e-uuid", a.familia.Paciente.String() + "0", "%00", "'%20OR%201=1"} {
		a.negado(a.pedir(a.familia.Responsavel, "GET", "/api/pacientes/"+id), 404, corpoNaoEncontrado)
	}
}

// RF-02
func TestPapelInsuficiente(t *testing.T) {
	a := novoAmbiente(t)
	paciente := doPaciente(a.familia.Paciente)
	a.negado(a.pedir(a.familia.Cuidadoras[0], "GET", paciente+"/exportacao"), 403, corpoSemPapel)
	a.negado(a.pedir(a.familia.Responsavel, "POST", paciente+"/plantao/assumir"), 403, corpoSemPapel)
	a.aceito(a.pedir(a.familia.Responsavel, "GET", paciente+"/exportacao"))
	a.aceito(a.pedir(a.familia.Cuidadoras[0], "POST", paciente+"/plantao/assumir"))
}

// O papel é o do paciente do caminho, e não o de outro vínculo da mesma pessoa.
func TestPapelDeOutroPaciente(t *testing.T) {
	a := novoAmbiente(t)
	outra := testebanco.Familia(t, a.pool)
	a.executar(`INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'cuidadora')`,
		outra.Paciente, a.familia.Responsavel)
	a.negado(a.pedir(a.familia.Responsavel, "GET", doPaciente(outra.Paciente)+"/exportacao"), 403, corpoSemPapel)
}

// RF-01: rota de paciente exige termo aceito. A da própria conta não exige.
func TestTermoPendente(t *testing.T) {
	a := novoAmbiente(t)
	a.executar(`UPDATE usuarios SET termo_aceito_em = NULL WHERE id = $1`, a.familia.Responsavel)
	a.negado(a.pedir(a.familia.Responsavel, "GET", doPaciente(a.familia.Paciente)), 403, corpoTermoPendente)
	a.aceito(a.pedir(a.familia.Responsavel, "GET", "/api/eu"))
}

func TestRotaSemPapelNega(t *testing.T) {
	a := novoAmbiente(t)
	a.negado(a.pedir(a.familia.Responsavel, "GET", "/api/esquecida"), 403, corpoSemPapel)
	a.negado(a.pedir(a.familia.Responsavel, "GET", doPaciente(a.familia.Paciente)+"/esquecida"), 403, corpoSemPapel)
}

func TestMembroNoContexto(t *testing.T) {
	a := novoAmbiente(t)
	a.executar(`UPDATE pacientes SET fuso = 'America/Manaus' WHERE id = $1`, a.familia.Paciente)
	a.aceito(a.pedir(a.familia.Cuidadoras[1], "GET", doPaciente(a.familia.Paciente)))
	m := a.recebidos[0]
	if m.Usuario != a.familia.Cuidadoras[1] || m.Paciente != a.familia.Paciente || m.Papel != "cuidadora" {
		t.Errorf("membro = %+v", m)
	}
	if m.Fuso == nil || m.Fuso.String() != "America/Manaus" {
		t.Errorf("fuso = %v", m.Fuso)
	}
	if fora := Atual(context.Background()); fora != (Membro{}) {
		t.Errorf("fora do Proteger, membro = %+v", fora)
	}
}

// Falha interna nega o acesso, e nem a resposta nem o log dizem o motivo.
func TestFalhaInternaNega(t *testing.T) {
	a := novoAmbiente(t)
	a.executar(`UPDATE pacientes SET fuso = 'Fuso/Ficticio' WHERE id = $1`, a.familia.Paciente)
	a.negado(a.pedir(a.familia.Responsavel, "GET", doPaciente(a.familia.Paciente)), 500,
		`{"codigo":"erro_interno","mensagem":"Erro interno.","detalhe":""}`)
	if registro := a.log.String(); !strings.Contains(registro, "erro_interno") || strings.Contains(registro, "Ficticio") {
		t.Errorf("log = %s", registro)
	}
}

// Sem o Autenticar por fora, a rota protegida nega antes de tocar no banco.
func TestSemSessao(t *testing.T) {
	for _, rota := range []web.Rota{
		{Metodo: "GET", Padrao: "/api/eu", Papeis: []string{web.Logado}},
		{Metodo: "GET", Padrao: "/api/pacientes/{paciente}", Papeis: []string{"responsavel"}},
	} {
		rota.Handler = func(http.ResponseWriter, *http.Request) error {
			t.Errorf("%s: o handler executou", rota.Padrao)
			return nil
		}
		w := httptest.NewRecorder()
		Proteger(nil, rota).ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
		if w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "nao_autenticado") {
			t.Errorf("%s: resposta = %d %s", rota.Padrao, w.Code, w.Body)
		}
	}
}

func TestRotaPublica(t *testing.T) {
	rota := web.Rota{Metodo: "GET", Padrao: "/api/saude", Publica: true,
		Handler: func(w http.ResponseWriter, _ *http.Request) error {
			w.WriteHeader(http.StatusNoContent)
			return nil
		}}
	w := httptest.NewRecorder()
	Proteger(nil, rota).ServeHTTP(w, httptest.NewRequest("GET", "/api/saude", nil))
	if w.Code != http.StatusNoContent {
		t.Errorf("status = %d, esperado 204", w.Code)
	}
}

func TestMontagemRecusada(t *testing.T) {
	const semPaciente, comPaciente = "/api/itens", "/api/pacientes/{paciente}/itens"
	casos := map[string]web.Rota{
		"logado com papel":          {Padrao: comPaciente, Papeis: []string{web.Logado, "responsavel"}},
		"papel com logado":          {Padrao: comPaciente, Papeis: []string{"responsavel", web.Logado}},
		"pública com papel":         {Padrao: comPaciente, Publica: true, Papeis: []string{"responsavel"}},
		"pública com logado":        {Padrao: semPaciente, Publica: true, Papeis: []string{web.Logado}},
		"papel sem paciente":        {Padrao: semPaciente, Papeis: []string{"responsavel"}},
		"paciente com outro nome":   {Padrao: "/api/pacientes/{id}", Papeis: []string{"responsavel"}},
		"logado com paciente":       {Padrao: comPaciente, Papeis: []string{web.Logado}},
		"pública com paciente":      {Padrao: comPaciente, Publica: true},
		"papel que não existe":      {Padrao: comPaciente, Papeis: []string{"cuidador"}},
		"papel certo e outro falso": {Padrao: comPaciente, Papeis: []string{"responsavel", "medico"}},
	}
	for nome, rota := range casos {
		t.Run(nome, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Error("a montagem foi aceita")
				}
			}()
			Proteger(nil, rota)
		})
	}
}

func TestRotaDePacienteComOutroNomeExigePapel(t *testing.T) {
	for _, rota := range []web.Rota{
		{Metodo: "GET", Padrao: "/api/pacientes/{id}", Papeis: []string{web.Logado}},
		{Metodo: "GET", Padrao: "/api/pacientes/{id}/registros", Publica: true},
		{Metodo: "GET", Padrao: "/api/pacientes/{paciente...}", Papeis: []string{web.Logado}},
	} {
		if conferirRota(rota) == nil {
			t.Errorf("%s montaria sem conferir o vínculo", rota.Padrao)
		}
	}
}
