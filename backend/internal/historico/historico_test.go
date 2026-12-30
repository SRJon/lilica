package historico

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

type valor struct {
	Quantidade string   `json:"quantidade"`
	Horarios   []string `json:"horarios"`
}

type item struct {
	ID    uuid.UUID
	Autor struct {
		ID   uuid.UUID
		Nome string
	}
	CriadaEm    string          `json:"criada_em"`
	Motivo      string          `json:"motivo"`
	ItemTipo    string          `json:"item_tipo"`
	ItemID      uuid.UUID       `json:"item_id"`
	ValorAntigo json.RawMessage `json:"valor_antigo"`
	ValorNovo   json.RawMessage `json:"valor_novo"`
}

func novoRemedio(t *testing.T, pool *pgxpool.Pool, paciente uuid.UUID) uuid.UUID {
	t.Helper()
	id := uuid.New()
	_, err := pool.Exec(t.Context(), `INSERT INTO remedios
		(id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio Fictício', 'comprimido', 'oral', 30, false, 7)`, id, paciente)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func cuidadora(f testebanco.FamiliaFicticia) acesso.Membro {
	return acesso.Membro{Usuario: f.Cuidadoras[0], Paciente: f.Paciente, Papel: "cuidadora", Fuso: time.UTC}
}

func responsavel(f testebanco.FamiliaFicticia) acesso.Membro {
	return acesso.Membro{Usuario: f.Responsavel, Paciente: f.Paciente, Papel: "responsavel", Fuso: time.UTC}
}

// troca é uma alteração de prescrição válida.
func troca(remedio uuid.UUID, motivo string) Alteracao {
	return Alteracao{
		Remedio: remedio, Item: uuid.New(), Tipo: TipoPrescricao, Motivo: motivo,
		Antigo: valor{"1", []string{"08:00", "20:00"}}, Novo: valor{"0.5", []string{"08:00"}},
	}
}

func gravar(t *testing.T, pool *pgxpool.Pool, m acesso.Membro, a Alteracao) error {
	t.Helper()
	return banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) error { return Gravar(t.Context(), tx, m, a) })
}

func gravarOK(t *testing.T, pool *pgxpool.Pool, m acesso.Membro, a Alteracao) {
	t.Helper()
	if err := gravar(t, pool, m, a); err != nil {
		t.Fatal(err)
	}
}

// pedir chama a rota atrás da sessão e do Proteger de verdade.
func pedir(t *testing.T, pool *pgxpool.Pool, usuario uuid.UUID, paciente, remedio string) *httptest.ResponseRecorder {
	t.Helper()
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, s.Autenticar(acesso.Proteger(pool, rota)))
	}
	token := uuid.NewString()
	_, err := pool.Exec(t.Context(),
		`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/pacientes/"+paciente+"/remedios/"+remedio+"/alteracoes", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w
}

func listar(t *testing.T, pool *pgxpool.Pool, usuario, paciente, remedio uuid.UUID) []item {
	t.Helper()
	w := pedir(t, pool, usuario, paciente.String(), remedio.String())
	var corpo struct{ Itens []item }
	if err := json.Unmarshal(w.Body.Bytes(), &corpo); w.Code != http.StatusOK || err != nil {
		t.Fatalf("lista = %d %s (%v)", w.Code, w.Body, err)
	}
	if corpo.Itens == nil {
		t.Fatalf("itens veio null: %s", w.Body)
	}
	return corpo.Itens
}

// conferirFalha passa o erro pela resposta da API, que é o que o cliente vê.
func conferirFalha(t *testing.T, err error, status int, codigo, detalhe string) {
	t.Helper()
	if err == nil {
		t.Fatal("esperava erro, veio nil")
	}
	w := httptest.NewRecorder()
	web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).
		ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	conferirResposta(t, w, status, codigo, detalhe)
}

func conferirResposta(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var e struct{ Codigo, Detalhe string }
	_ = json.Unmarshal(w.Body.Bytes(), &e)
	if w.Code != status || e.Codigo != codigo || e.Detalhe != detalhe {
		t.Fatalf("resposta = %d %+v, esperado %d %s %q", w.Code, e, status, codigo, detalhe)
	}
}

func contar(t *testing.T, pool *pgxpool.Pool, consulta string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(t.Context(), consulta, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func conferirJSON(t *testing.T, campo string, veio json.RawMessage, esperado valor) {
	t.Helper()
	var v valor
	if err := json.Unmarshal(veio, &v); err != nil {
		t.Fatalf("%s = %s: %v", campo, veio, err)
	}
	if v.Quantidade != esperado.Quantidade || strings.Join(v.Horarios, ",") != strings.Join(esperado.Horarios, ",") {
		t.Errorf("%s = %+v, esperado %+v", campo, v, esperado)
	}
}

// RF-34: sem motivo, a alteração do item também não entra.
func TestMotivoVazio(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	for nome, motivo := range map[string]string{
		"vazio": "", "espaços": "   ", "quebra de linha": "\n\t ",
		"longo": strings.Repeat("á", 501), "nulo": "a\x00b",
	} {
		t.Run(nome, func(t *testing.T) {
			err := banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) error {
				if _, err := tx.Exec(t.Context(), `UPDATE remedios SET prazo_aviso_dias = 99 WHERE id = $1`, remedio); err != nil {
					return err
				}
				return Gravar(t.Context(), tx, cuidadora(f), troca(remedio, motivo))
			})
			conferirFalha(t, err, http.StatusUnprocessableEntity, "entrada_invalida", "motivo")
		})
	}
	if n := contar(t, pool, `SELECT count(*) FROM remedios WHERE prazo_aviso_dias = 99`); n != 0 {
		t.Error("a alteração do remédio entrou sem histórico")
	}
	if n := contar(t, pool, `SELECT count(*) FROM alteracoes`); n != 0 {
		t.Errorf("alteracoes = %d, esperado 0", n)
	}
	gravarOK(t, pool, cuidadora(f), troca(remedio, strings.Repeat("á", 500)))
}

// RF-34
func TestGravaAntigoENovo(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	a := troca(remedio, "Médico reduziu a dose")
	antes := time.Now().Add(-time.Minute)
	gravarOK(t, pool, cuidadora(f), a)

	itens := listar(t, pool, f.Responsavel, f.Paciente, remedio)
	if len(itens) != 1 {
		t.Fatalf("itens = %d, esperado 1", len(itens))
	}
	i := itens[0]
	if i.ID == uuid.Nil || i.Autor.ID != f.Cuidadoras[0] || i.Autor.Nome != "Cuidadora Um" {
		t.Errorf("id e autor = %v %+v", i.ID, i.Autor)
	}
	if i.Motivo != a.Motivo || i.ItemTipo != "prescricao" || i.ItemID != a.Item {
		t.Errorf("item = %+v", i)
	}
	hora, err := time.Parse(time.RFC3339, i.CriadaEm)
	if err != nil || !strings.HasSuffix(i.CriadaEm, "Z") || hora.Before(antes) || hora.After(time.Now().Add(time.Minute)) {
		t.Errorf("criada_em = %q (%v)", i.CriadaEm, err)
	}
	conferirJSON(t, "valor_antigo", i.ValorAntigo, a.Antigo.(valor))
	conferirJSON(t, "valor_novo", i.ValorNovo, a.Novo.(valor))
}

// RF-34
func TestCuidadoraAvisa(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	// Duas alterações seguidas são dois fatos, e cada uma avisa.
	gravarOK(t, pool, cuidadora(f), troca(remedio, "Motivo reservado"))
	gravarOK(t, pool, cuidadora(f), troca(remedio, "Motivo reservado"))
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes
		WHERE tipo = 'prescricao_alterada' AND destinatario_id = $1 AND paciente_id = $2`, f.Responsavel, f.Paciente); n != 2 {
		t.Errorf("avisos ao responsável = %d, esperado 2", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes`); n != 2 {
		t.Errorf("avisos no total = %d, esperado 2", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE chave ILIKE '%reservado%' OR chave ILIKE '%fict%'`); n != 0 {
		t.Error("a chave do aviso leva conteúdo")
	}
}

// A volta tem aviso próprio. O histórico entra igual, com as mesmas recusas.
func TestGravarSemAviso(t *testing.T) {
	pool := testebanco.Novo(t)
	f, outra := testebanco.Familia(t, pool), testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	semAviso := func(a Alteracao) error {
		return banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) error { return GravarSemAviso(t.Context(), tx, cuidadora(f), a) })
	}
	a := troca(remedio, "Motivo")
	if err := semAviso(a); err != nil {
		t.Fatal(err)
	}
	itens := listar(t, pool, f.Responsavel, f.Paciente, remedio)
	if len(itens) != 1 || itens[0].ItemID != a.Item || itens[0].Motivo != "Motivo" || itens[0].Autor.ID != f.Cuidadoras[0] {
		t.Errorf("itens = %+v", itens)
	}
	conferirFalha(t, semAviso(troca(remedio, " ")), http.StatusUnprocessableEntity, "entrada_invalida", "motivo")
	alheio := novoRemedio(t, pool, outra.Paciente)
	conferirFalha(t, semAviso(troca(alheio, "Invasão")), http.StatusNotFound, "nao_encontrado", "")
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes`); n != 0 {
		t.Errorf("avisos = %d, esperado 0", n)
	}
}

// RF-34
func TestResponsavelNaoSeAvisa(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	gravarOK(t, pool, responsavel(f), troca(remedio, "Médico reduziu a dose"))
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes`); n != 0 {
		t.Errorf("avisos = %d, esperado 0", n)
	}
	if n := len(listar(t, pool, f.Responsavel, f.Paciente, remedio)); n != 1 {
		t.Errorf("itens = %d, esperado 1", n)
	}
}

// RF-34: o cadastro segue a mesma regra, com aviso.
func TestCadastro(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	for nome, antigo := range map[string]any{"nil": nil, "ponteiro nulo": (*valor)(nil)} {
		t.Run(nome, func(t *testing.T) {
			remedio := novoRemedio(t, pool, f.Paciente)
			gravarOK(t, pool, cuidadora(f), Alteracao{
				Remedio: remedio, Item: remedio, Tipo: TipoRemedio, Antigo: antigo, Novo: valor{Quantidade: "1"},
			})
			itens := listar(t, pool, f.Cuidadoras[1], f.Paciente, remedio)
			if len(itens) != 1 || itens[0].Motivo != "cadastro" || itens[0].ItemTipo != "remedio" || string(itens[0].ValorAntigo) != "null" {
				t.Fatalf("itens = %+v", itens)
			}
			if n := contar(t, pool, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1 AND valor_antigo IS NULL`, remedio); n != 1 {
				t.Error("valor_antigo não é NULL no banco")
			}
		})
	}
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE destinatario_id = $1`, f.Responsavel); n != 2 {
		t.Errorf("avisos = %d, esperado 2", n)
	}
}

// RF-34: vale também para duas alterações na mesma transação.
func TestOrdem(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	motivos := []string{"um", "dois", "três", "quatro", "cinco", "seis"}
	err := banco.EmTransacao(t.Context(), pool, func(tx pgx.Tx) error {
		for _, motivo := range motivos[:5] {
			if err := Gravar(t.Context(), tx, cuidadora(f), troca(remedio, motivo)); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	gravarOK(t, pool, responsavel(f), troca(remedio, motivos[5]))
	var veio []string
	for _, i := range listar(t, pool, f.Responsavel, f.Paciente, remedio) {
		veio = append(veio, i.Motivo)
	}
	if s := strings.Join(veio, " "); s != "seis cinco quatro três dois um" {
		t.Errorf("ordem = %s", s)
	}
}

// RF-02 e RF-34
func TestRemedioDeOutraFamilia(t *testing.T) {
	pool := testebanco.Novo(t)
	f, outra := testebanco.Familia(t, pool), testebanco.Familia(t, pool)
	alheio := novoRemedio(t, pool, outra.Paciente)
	gravarOK(t, pool, cuidadora(outra), troca(alheio, "Da outra família"))

	conferirFalha(t, gravar(t, pool, cuidadora(f), troca(alheio, "Invasão")), http.StatusNotFound, "nao_encontrado", "")
	if n := contar(t, pool, `SELECT count(*) FROM alteracoes`); n != 1 {
		t.Errorf("alteracoes = %d, esperado 1", n)
	}
	if n := contar(t, pool, `SELECT count(*) FROM notificacoes WHERE paciente_id = $1`, f.Paciente); n != 0 {
		t.Errorf("avisos = %d, esperado 0", n)
	}
	for _, remedio := range []string{alheio.String(), uuid.NewString(), "nao-e-uuid"} {
		conferirResposta(t, pedir(t, pool, f.Responsavel, f.Paciente.String(), remedio), http.StatusNotFound, "nao_encontrado", "")
	}
	conferirResposta(t, pedir(t, pool, f.Responsavel, outra.Paciente.String(), alheio.String()), http.StatusNotFound, "nao_encontrado", "")

	// Remédio próprio ainda sem histórico não é 404.
	if n := len(listar(t, pool, f.Responsavel, f.Paciente, novoRemedio(t, pool, f.Paciente))); n != 0 {
		t.Errorf("itens = %d, esperado 0", n)
	}
}

func TestAlteracaoInvalida(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	remedio := novoRemedio(t, pool, f.Paciente)
	for nome, mudar := range map[string]func(*Alteracao){
		"tipo":             func(a *Alteracao) { a.Tipo = "estoque" },
		"item vazio":       func(a *Alteracao) { a.Item = uuid.Nil },
		"novo nulo":        func(a *Alteracao) { a.Novo = nil },
		"troca sem antigo": func(a *Alteracao) { a.Antigo = nil },
		"novo é texto":     func(a *Alteracao) { a.Novo = "x" },
		"antigo é lista":   func(a *Alteracao) { a.Antigo = []int{1} },
	} {
		t.Run(nome, func(t *testing.T) {
			a := troca(remedio, "Motivo")
			mudar(&a)
			if err := gravar(t, pool, cuidadora(f), a); !errors.Is(err, ErrAlteracaoInvalida) {
				t.Errorf("erro = %v, esperado ErrAlteracaoInvalida", err)
			}
		})
	}
}

// Só o responsável dispensa o aviso. Papel vazio não pode calar a alteração.
func TestPapelVazioAvisa(t *testing.T) {
	pool := testebanco.Novo(t)
	f := testebanco.Familia(t, pool)
	m := cuidadora(f)
	m.Papel = ""
	gravarOK(t, pool, m, troca(novoRemedio(t, pool, f.Paciente), "Motivo"))
	var avisos int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM notificacoes WHERE destinatario_id = $1`, f.Responsavel).Scan(&avisos); err != nil {
		t.Fatal(err)
	}
	if avisos != 1 {
		t.Errorf("avisos = %d, esperado 1", avisos)
	}
}
