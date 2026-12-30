package remedio

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// cenario é uma família com as rotas atrás da sessão e do Proteger de verdade.
type cenario struct {
	testebanco.FamiliaFicticia
	pool *pgxpool.Pool
	api  http.Handler
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	pool := testebanco.Novo(t)
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, s.Autenticar(acesso.Proteger(pool, rota)))
	}
	return cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool, api: mux}
}

// outraFamilia usa o mesmo banco e as mesmas rotas.
func (c cenario) outraFamilia(t *testing.T) cenario {
	t.Helper()
	c.FamiliaFicticia = testebanco.Familia(t, c.pool)
	return c
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (c cenario) contarLinhas(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := c.pool.QueryRow(t.Context(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

type corpo map[string]any

// com devolve uma cópia com outros valores. O valor `ausente` tira a chave.
func (b corpo) com(mudancas corpo) corpo {
	novo := maps.Clone(b)
	for chave, valor := range mudancas {
		if valor == ausente {
			delete(novo, chave)
			continue
		}
		novo[chave] = valor
	}
	return novo
}

const ausente = "<ausente>"

func novo(id uuid.UUID) corpo {
	return corpo{
		"id": id, "nome": "Remédio fictício", "unidade": "comprimido", "via": "oral",
		"rendimento": "30", "exige_receita": true,
	}
}

func alteracao() corpo {
	return corpo{
		"motivo": "A caixa mudou", "nome": "Remédio fictício", "unidade": "comprimido", "via": "oral",
		"rendimento": "30", "validade_aberto_dias": nil, "exige_receita": true,
		"prazo_aviso_dias": 20, "saldo_minimo_doses": nil,
	}
}

func (c cenario) pedir(t *testing.T, metodo string, usuario uuid.UUID, resto string, b corpo) *httptest.ResponseRecorder {
	t.Helper()
	token := uuid.NewString()
	c.executar(t, `INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	bruto, err := json.Marshal(b)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(metodo, "/api/pacientes/"+c.Paciente.String()+"/remedios"+resto, strings.NewReader(string(bruto)))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	c.api.ServeHTTP(w, r)
	return w
}

// cadastrar cria pela API, como responsável, e devolve o id.
func (c cenario) cadastrar(t *testing.T, mudancas corpo) uuid.UUID {
	t.Helper()
	id := uuid.New()
	lerFicha(t, c.pedir(t, http.MethodPost, c.Responsavel, "", novo(id).com(mudancas)), http.StatusCreated)
	return id
}

func (c cenario) ficha(t *testing.T, id uuid.UUID) ficha {
	t.Helper()
	return lerFicha(t, c.pedir(t, http.MethodGet, c.Cuidadoras[0], "/"+id.String(), nil), http.StatusOK)
}

func (c cenario) lista(t *testing.T) []item {
	t.Helper()
	w := c.pedir(t, http.MethodGet, c.Cuidadoras[0], "", nil)
	var l lista
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &l) != nil {
		t.Fatalf("lista = %d %s", w.Code, w.Body)
	}
	return l.Itens
}

func (c cenario) contar(t *testing.T, remedio uuid.UUID, quantidade string) {
	t.Helper()
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		_, err := estoque.Contar(t.Context(), tx, estoque.Contagem{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: remedio,
			Quantidade: decimal.RequireFromString(quantidade), OcorridoEm: time.Now(), Autor: c.Responsavel,
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// prescrever grava uma unidade às 20h, de `inicio` em diante.
func (c cenario) prescrever(t *testing.T, remedio uuid.UUID, inicio time.Time) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
		VALUES ($1, $2, $3, gen_random_uuid(), 'fixa', 1, '{20:00}', $4, $5)`, id, c.Paciente, remedio, inicio, c.Responsavel)
	return id
}

// amanha evita a dose pendente de hoje, que tiraria uma unidade da previsão.
func amanha(t *testing.T) time.Time {
	t.Helper()
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Fatal(err)
	}
	ano, mes, dia := time.Now().In(fuso).Date()
	return time.Date(ano, mes, dia+1, 0, 0, 0, 0, time.UTC)
}

func lerFicha(t *testing.T, w *httptest.ResponseRecorder, status int) ficha {
	t.Helper()
	var f ficha
	if w.Code != status {
		t.Fatalf("resposta = %d %s, esperado %d", w.Code, w.Body, status)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func conferirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var e struct{ Codigo, Detalhe string }
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatalf("resposta = %d %s: %v", w.Code, w.Body, err)
	}
	if w.Code != status || e.Codigo != codigo || e.Detalhe != detalhe {
		t.Fatalf("resposta = %d %s, esperado %d %s %q", w.Code, w.Body, status, codigo, detalhe)
	}
}

func (c cenario) alteracoes(t *testing.T, remedio uuid.UUID) int {
	t.Helper()
	return c.contarLinhas(t, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1`, remedio)
}

func (c cenario) situacoes(t *testing.T, remedio uuid.UUID) []string {
	t.Helper()
	linhas, err := c.pool.Query(t.Context(), `SELECT situacao FROM reposicoes WHERE remedio_id = $1 ORDER BY situacao`, remedio)
	if err != nil {
		t.Fatal(err)
	}
	s, err := pgx.CollectRows(linhas, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// RF-09
func TestCadastrar(t *testing.T) {
	c := novoCenario(t)
	casos := map[string]struct {
		mudancas corpo
		prazo    int32
	}{
		"com receita":     {corpo{"exige_receita": true}, 20},
		"sem receita":     {corpo{"exige_receita": false}, 10},
		"prazo escolhido": {corpo{"prazo_aviso_dias": 7}, 7},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			id := uuid.New()
			f := lerFicha(t, c.pedir(t, http.MethodPost, c.Responsavel, "", novo(id).com(caso.mudancas)), http.StatusCreated)
			if f.PrazoAvisoDias != caso.prazo {
				t.Errorf("prazo = %d, esperado %d", f.PrazoAvisoDias, caso.prazo)
			}
			if f.ID != id || f.Nome != "Remédio fictício" || f.Unidade != "comprimido" || f.Via != "oral" ||
				f.Rendimento.String() != "30" || !f.Saldo.IsZero() || f.DiasRestantes != nil || f.Baixo {
				t.Errorf("ficha = %+v", f)
			}
			n := c.contarLinhas(t, `SELECT count(*) FROM alteracoes WHERE remedio_id = $1 AND item_id = $1 AND autor_id = $2
				AND item_tipo = 'remedio' AND motivo = 'cadastro' AND valor_antigo IS NULL AND valor_novo->>'rendimento' = '30'`,
				id, c.Responsavel)
			if n != 1 {
				t.Errorf("cadastro no histórico = %d, esperado 1", n)
			}
		})
	}
}

// RF-07
func TestCadastroRepetido(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	f := lerFicha(t, c.pedir(t, http.MethodPost, c.Responsavel, "", novo(id).com(corpo{"nome": "Outro nome"})), http.StatusOK)
	if f.ID != id || f.Nome != "Remédio fictício" {
		t.Fatalf("ficha = %+v, esperado o que já estava gravado", f)
	}
	conferirErro(t, c.pedir(t, http.MethodPost, c.Cuidadoras[0], "", novo(id)), http.StatusConflict, "id_em_uso", "")
	b := c.outraFamilia(t)
	conferirErro(t, b.pedir(t, http.MethodPost, b.Responsavel, "", novo(id)), http.StatusConflict, "id_em_uso", "")
	// A mesma pessoa em dois pacientes também não acha o remédio do outro.
	c.executar(t, `INSERT INTO membros (paciente_id, usuario_id, papel) VALUES ($1, $2, 'responsavel')`, b.Paciente, c.Responsavel)
	conferirErro(t, b.pedir(t, http.MethodPost, c.Responsavel, "", novo(id)), http.StatusConflict, "id_em_uso", "")
	if n := c.alteracoes(t, id); n != 1 {
		t.Fatalf("alterações = %d, esperado 1", n)
	}
}

// RF-34: cadastro e alteração da cuidadora avisam o responsável.
func TestCuidadoraAvisa(t *testing.T) {
	c := novoCenario(t)
	id := uuid.New()
	avisos := func() int {
		return c.contarLinhas(t, `SELECT count(*) FROM notificacoes WHERE destinatario_id = $1 AND tipo = 'prescricao_alterada'`, c.Responsavel)
	}
	lerFicha(t, c.pedir(t, http.MethodPost, c.Cuidadoras[0], "", novo(id)), http.StatusCreated)
	if n := avisos(); n != 1 {
		t.Fatalf("avisos depois do cadastro = %d, esperado 1", n)
	}
	lerFicha(t, c.pedir(t, http.MethodPut, c.Cuidadoras[0], "/"+id.String(), alteracao()), http.StatusOK)
	if n := avisos(); n != 2 {
		t.Fatalf("avisos depois da alteração = %d, esperado 2", n)
	}
}

func TestEntradaInvalida(t *testing.T) {
	c := novoCenario(t)
	comuns := []struct {
		campo   string
		valores []any
	}{
		{"nome", []any{ausente, nil, "", "  ", strings.Repeat("á", 201)}},
		{"unidade", []any{ausente, "caixa"}},
		{"via", []any{ausente, "venosa"}},
		{"rendimento", []any{ausente, nil, "0", "0.000", "-1", "1.0005", 30}},
		{"validade_aberto_dias", []any{0, -1, 3651, "28"}},
		{"exige_receita", []any{ausente, nil, "sim"}},
		{"prazo_aviso_dias", []any{nil, 0, -1, 3651, 3000000000, 1.5}},
		{"saldo_minimo_doses", []any{-1}},
		{"dose_sugerida", []any{"1"}},
	}
	id := c.cadastrar(t, nil)
	for _, caso := range comuns {
		for _, valor := range caso.valores {
			t.Run(fmt.Sprintf("%s=%.20v", caso.campo, valor), func(t *testing.T) {
				mudanca := corpo{caso.campo: valor}
				w := c.pedir(t, http.MethodPost, c.Responsavel, "", novo(uuid.New()).com(mudanca))
				conferirErro(t, w, http.StatusUnprocessableEntity, "entrada_invalida", caso.campo)
				w = c.pedir(t, http.MethodPut, c.Responsavel, "/"+id.String(), alteracao().com(mudanca))
				conferirErro(t, w, http.StatusUnprocessableEntity, "entrada_invalida", caso.campo)
			})
		}
	}
	for _, valor := range []any{ausente, nil, "nao-e-id", uuid.Nil} {
		w := c.pedir(t, http.MethodPost, c.Responsavel, "", novo(uuid.New()).com(corpo{"id": valor}))
		conferirErro(t, w, http.StatusUnprocessableEntity, "entrada_invalida", "id")
	}
	// O PUT substitui tudo: o campo esquecido volta 422 em vez de apagar o valor.
	for _, campo := range []string{"validade_aberto_dias", "prazo_aviso_dias", "saldo_minimo_doses"} {
		w := c.pedir(t, http.MethodPut, c.Responsavel, "/"+id.String(), alteracao().com(corpo{campo: ausente}))
		conferirErro(t, w, http.StatusUnprocessableEntity, "entrada_invalida", campo)
	}
	if n := c.contarLinhas(t, `SELECT (SELECT count(*) FROM remedios) + (SELECT count(*) FROM alteracoes)`); n != 2 {
		t.Fatalf("remédios e alterações = %d, esperado só os 2 do cadastro", n)
	}
}

// RF-08
func TestListaPorPrazo(t *testing.T) {
	c := novoCenario(t)
	if w := c.pedir(t, http.MethodGet, c.Responsavel, "", nil); strings.TrimSpace(w.Body.String()) != `{"itens":[],"parados":[]}` {
		t.Fatalf("lista vazia = %s", w.Body)
	}
	c.cadastrar(t, corpo{"nome": "A sem prescrição"})
	for _, r := range []struct{ nome, saldo string }{{"B longo", "40"}, {"C curto", "5"}, {"D médio", "25.5"}} {
		id := c.cadastrar(t, corpo{"nome": r.nome})
		c.prescrever(t, id, amanha(t))
		c.contar(t, id, r.saldo)
	}
	c.outraFamilia(t).cadastrar(t, corpo{"nome": "De outra família"})

	var obtidos []string
	for _, i := range c.lista(t) {
		dias := "nulo"
		if i.DiasRestantes != nil {
			dias = fmt.Sprint(*i.DiasRestantes)
		}
		obtidos = append(obtidos, fmt.Sprintf("%s saldo=%s dias=%s baixo=%t", i.Nome, i.Saldo, dias, i.Baixo))
	}
	esperados := []string{
		"C curto saldo=5 dias=5 baixo=true", "D médio saldo=25.5 dias=25 baixo=false",
		"B longo saldo=40 dias=40 baixo=false", "A sem prescrição saldo=0 dias=nulo baixo=false",
	}
	if !slices.Equal(obtidos, esperados) {
		t.Fatalf("lista = %q\nesperado %q", obtidos, esperados)
	}
}

// RF-21: o remédio só se necessário mostra doses no lugar de dias.
func TestDosesRestantes(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, corpo{"unidade": "gota", "rendimento": "400", "saldo_minimo_doses": 5})
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, inicio, intervalo_minimo_min, maximo_dia, autor_id)
		VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'se_necessario', 20, $3, 60, 4, $4)`, c.Paciente, id, amanha(t), c.Responsavel)
	c.contar(t, id, "190")
	for _, i := range append(c.lista(t), c.ficha(t, id).item) {
		if i.DiasRestantes != nil || i.DosesRestantes == nil || *i.DosesRestantes != 9 || i.Baixo {
			t.Errorf("item = %+v, esperado 9 doses e dias nulo", i)
		}
	}
}

func TestUnidadeTravada(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	caminho := "/" + id.String()
	emGotas := alteracao().com(corpo{"unidade": "gota"})
	if f := lerFicha(t, c.pedir(t, http.MethodPut, c.Responsavel, caminho, emGotas), http.StatusOK); f.Unidade != "gota" {
		t.Fatalf("unidade = %q, esperado gota antes de qualquer movimento", f.Unidade)
	}
	c.contar(t, id, "10")
	conferirErro(t, c.pedir(t, http.MethodPut, c.Responsavel, caminho, alteracao()), http.StatusConflict, "unidade_travada", "")
	if f := c.ficha(t, id); f.Unidade != "gota" || c.alteracoes(t, id) != 2 {
		t.Fatalf("a recusa gravou algo: unidade %q, %d alterações", f.Unidade, c.alteracoes(t, id))
	}
	// Os outros campos seguem livres depois do movimento.
	if f := lerFicha(t, c.pedir(t, http.MethodPut, c.Responsavel, caminho, emGotas.com(corpo{"rendimento": "60"})), http.StatusOK); f.Rendimento.String() != "60" {
		t.Fatalf("rendimento = %s, esperado 60", f.Rendimento)
	}
}

// A prescrição guarda só o número: com outra unidade, 10 gotas virariam 10 ml.
func TestUnidadeTravadaComPrescricao(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	c.prescrever(t, id, amanha(t))
	caminho := "/" + id.String()
	conferirErro(t, c.pedir(t, http.MethodPut, c.Responsavel, caminho, alteracao().com(corpo{"unidade": "gota"})), http.StatusConflict, "unidade_travada", "")
	if f := c.ficha(t, id); f.Unidade != "comprimido" || c.alteracoes(t, id) != 1 {
		t.Fatalf("a recusa gravou algo: unidade %q, %d alterações", f.Unidade, c.alteracoes(t, id))
	}
	lerFicha(t, c.pedir(t, http.MethodPut, c.Responsavel, caminho, alteracao().com(corpo{"rendimento": "60"})), http.StatusOK)
}

// A entrada de estoque em andamento também trava a unidade. Sem a trava do
// remédio, 30 comprimidos virariam 30 gotas.
func TestUnidadeTravadaNaCorrida(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	entrada, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = entrada.Rollback(context.Background()) }()
	if _, err := estoque.Travar(t.Context(), entrada, c.Paciente, id); err != nil {
		t.Fatal(err)
	}
	err = estoque.Mover(t.Context(), entrada, estoque.Movimento{
		ID: uuid.New(), Paciente: c.Paciente, Remedio: id, Quantidade: decimal.NewFromInt(30),
		Motivo: estoque.Entrada, OcorridoEm: time.Now(), Autor: c.Responsavel,
	})
	if err != nil {
		t.Fatal(err)
	}

	resposta := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		resposta <- c.pedir(t, http.MethodPut, c.Responsavel, "/"+id.String(), alteracao().com(corpo{"unidade": "gota"}))
	}()
	parada := `SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
	for tentativa := 0; c.contarLinhas(t, parada) == 0; tentativa++ {
		if tentativa == 200 {
			t.Fatal("a alteração não esperou a entrada")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := entrada.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	conferirErro(t, <-resposta, http.StatusConflict, "unidade_travada", "")
}

// RF-34: sem motivo, nada é gravado.
func TestAlterarExigeMotivo(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	c.prescrever(t, id, amanha(t))
	c.contar(t, id, "30")
	for _, motivo := range []any{ausente, nil, "", "  ", strings.Repeat("a", 501)} {
		b := alteracao().com(corpo{"motivo": motivo, "nome": "Nome novo", "prazo_aviso_dias": 40})
		conferirErro(t, c.pedir(t, http.MethodPut, c.Cuidadoras[0], "/"+id.String(), b), http.StatusUnprocessableEntity, "entrada_invalida", "motivo")
	}
	if f := c.ficha(t, id); f.Nome != "Remédio fictício" || f.PrazoAvisoDias != 20 {
		t.Errorf("o remédio mudou: %+v", f)
	}
	if n, s := c.alteracoes(t, id), c.situacoes(t, id); n != 1 || len(s) != 0 {
		t.Errorf("alterações = %d e reposições = %v, esperado só o cadastro", n, s)
	}
}

// RF-34: a correção só do nome dispensa o motivo. O aplicativo já instalado manda o dele, e ele fica.
func TestAlterarSoONome(t *testing.T) {
	c := novoCenario(t)
	const avisos = `SELECT count(*) FROM notificacoes WHERE tipo = 'prescricao_alterada' AND paciente_id = $1`
	for nome, caso := range map[string]struct {
		motivo   any
		esperado string
	}{
		"ausente": {ausente, "correção do nome"},
		"nulo":    {nil, "correção do nome"},
		"vazio":   {"", "correção do nome"},
		"espaços": {"  ", "correção do nome"},
		"enviado": {"Nome errado na caixa", "Nome errado na caixa"},
	} {
		t.Run(nome, func(t *testing.T) {
			id := c.cadastrar(t, corpo{"validade_aberto_dias": 28, "saldo_minimo_doses": 4, "rendimento": "60.5"})
			// O mesmo rendimento, escrito de outro jeito, não é mudança.
			b := alteracao().com(corpo{"motivo": caso.motivo, "nome": "Nome certo", "validade_aberto_dias": 28, "saldo_minimo_doses": 4, "rendimento": "60.500"})
			antes := c.contarLinhas(t, avisos, c.Paciente)
			f := lerFicha(t, c.pedir(t, http.MethodPut, c.Cuidadoras[0], "/"+id.String(), b), http.StatusOK)
			if f.Nome != "Nome certo" {
				t.Errorf("nome = %q", f.Nome)
			}
			var motivo, antigo, novo string
			err := c.pool.QueryRow(t.Context(), `SELECT motivo, valor_antigo->>'nome', valor_novo->>'nome' FROM alteracoes
				WHERE remedio_id = $1 AND valor_antigo IS NOT NULL`, id).Scan(&motivo, &antigo, &novo)
			if err != nil {
				t.Fatal(err)
			}
			if motivo != caso.esperado || antigo != "Remédio fictício" || novo != "Nome certo" {
				t.Errorf("motivo = %q, antigo = %q e novo = %q", motivo, antigo, novo)
			}
			if n := c.contarLinhas(t, avisos, c.Paciente); n != antes+1 {
				t.Errorf("avisos = %d, esperado %d", n, antes+1)
			}
		})
	}
}

// Cada campo além do nome continua exigindo motivo, sozinho ou junto do nome.
func TestAlterarOutroCampoExigeMotivo(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	for campo, valor := range map[string]any{
		"unidade": "ml", "via": "sublingual", "rendimento": "31", "validade_aberto_dias": 28,
		"exige_receita": false, "prazo_aviso_dias": 21, "saldo_minimo_doses": 0,
	} {
		for _, nome := range []string{"Remédio fictício", "Nome novo"} {
			b := alteracao().com(corpo{"motivo": ausente, "nome": nome, campo: valor})
			conferirErro(t, c.pedir(t, http.MethodPut, c.Responsavel, "/"+id.String(), b), http.StatusUnprocessableEntity, "entrada_invalida", "motivo")
		}
	}
	longo := alteracao().com(corpo{"motivo": strings.Repeat("a", 501), "nome": "Nome novo"})
	conferirErro(t, c.pedir(t, http.MethodPut, c.Responsavel, "/"+id.String(), longo), http.StatusUnprocessableEntity, "entrada_invalida", "motivo")
	if f := c.ficha(t, id); f.Nome != "Remédio fictício" || c.alteracoes(t, id) != 1 {
		t.Errorf("o remédio mudou: %+v", f)
	}
}

// A primeira tentativa gravou e a resposta se perdeu: repetir devolve a ficha, sem histórico em dobro.
func TestRepetirCorrecaoDoNome(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	b := alteracao().com(corpo{"motivo": ausente, "nome": "Nome certo"})
	for range 2 {
		if f := lerFicha(t, c.pedir(t, http.MethodPut, c.Cuidadoras[0], "/"+id.String(), b), http.StatusOK); f.Nome != "Nome certo" {
			t.Errorf("nome = %q", f.Nome)
		}
	}
	if n := c.alteracoes(t, id); n != 2 {
		t.Errorf("alterações = %d, esperado cadastro e correção", n)
	}
}

// RF-34: o histórico guarda o valor antigo, o novo, o motivo e o autor.
func TestAlterarGuardaHistorico(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, corpo{"validade_aberto_dias": 28})
	mudanca := corpo{
		"nome": "Nome novo", "via": "sublingual", "rendimento": "60.5", "validade_aberto_dias": nil,
		"exige_receita": false, "prazo_aviso_dias": 15, "saldo_minimo_doses": 0,
	}
	lerFicha(t, c.pedir(t, http.MethodPut, c.Cuidadoras[1], "/"+id.String(), alteracao().com(mudanca)), http.StatusOK)

	f := c.ficha(t, id)
	if f.Nome != "Nome novo" || f.Via != "sublingual" || f.Rendimento.String() != "60.5" || f.ValidadeAbertoDias != nil ||
		f.ExigeReceita || f.PrazoAvisoDias != 15 || f.SaldoMinimoDoses == nil || *f.SaldoMinimoDoses != 0 {
		t.Errorf("ficha = %+v", f)
	}
	var motivo string
	var autor uuid.UUID
	var antigo, novo map[string]any
	err := c.pool.QueryRow(t.Context(), `SELECT motivo, autor_id, valor_antigo, valor_novo FROM alteracoes
		WHERE remedio_id = $1 AND valor_antigo IS NOT NULL`, id).Scan(&motivo, &autor, &antigo, &novo)
	if err != nil {
		t.Fatal(err)
	}
	if motivo != "A caixa mudou" || autor != c.Cuidadoras[1] {
		t.Errorf("motivo = %q e autor = %s", motivo, autor)
	}
	esperadoAntigo := map[string]any{
		"id": id.String(), "nome": "Remédio fictício", "unidade": "comprimido", "via": "oral", "rendimento": "30",
		"validade_aberto_dias": 28.0, "exige_receita": true, "prazo_aviso_dias": 20.0, "saldo_minimo_doses": nil,
	}
	esperadoNovo := map[string]any{
		"id": id.String(), "nome": "Nome novo", "unidade": "comprimido", "via": "sublingual", "rendimento": "60.5",
		"validade_aberto_dias": nil, "exige_receita": false, "prazo_aviso_dias": 15.0, "saldo_minimo_doses": 0.0,
	}
	if !maps.Equal(antigo, esperadoAntigo) || !maps.Equal(novo, esperadoNovo) {
		t.Errorf("antigo = %v\nnovo = %v", antigo, novo)
	}
}

// RF-09
func TestAlterarPrazoReavalia(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	c.prescrever(t, id, amanha(t))
	c.contar(t, id, "30")
	conferir := func(prazo int, baixo bool, esperadas ...string) {
		t.Helper()
		f := lerFicha(t, c.pedir(t, http.MethodPut, c.Responsavel, "/"+id.String(), alteracao().com(corpo{"prazo_aviso_dias": prazo})), http.StatusOK)
		if s := c.situacoes(t, id); f.Baixo != baixo || !slices.Equal(s, esperadas) {
			t.Fatalf("prazo %d: baixo = %t e reposições = %v, esperado %t e %v", prazo, f.Baixo, s, baixo, esperadas)
		}
	}
	conferir(29, false)
	conferir(30, true, "aberta")
	conferir(20, false, "dispensada")
}

// RF-02
func TestOutroPaciente(t *testing.T) {
	a := novoCenario(t)
	b := a.outraFamilia(t)
	id := b.cadastrar(t, nil)
	for _, caminho := range []string{"/" + id.String(), "/" + uuid.NewString(), "/nao-e-id"} {
		conferirErro(t, a.pedir(t, http.MethodGet, a.Responsavel, caminho, nil), http.StatusNotFound, "nao_encontrado", "")
		conferirErro(t, a.pedir(t, http.MethodPut, a.Responsavel, caminho, alteracao().com(corpo{"nome": "Invadido"})),
			http.StatusNotFound, "nao_encontrado", "")
	}
	if itens := a.lista(t); len(itens) != 0 {
		t.Fatalf("lista = %+v, esperado vazia", itens)
	}
	if f := b.ficha(t, id); f.Nome != "Remédio fictício" || b.alteracoes(t, id) != 1 {
		t.Fatalf("o remédio da outra família mudou: %+v", f)
	}
}

// RF-37
func TestFichaInjetavel(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, corpo{"via": "injetavel", "unidade": "ui"})
	if f := c.ficha(t, id); f.UltimoLocal != nil {
		t.Fatalf("último local = %+v, esperado nulo sem dose", f.UltimoLocal)
	}
	p := c.prescrever(t, id, amanha(t).AddDate(0, 0, -30))
	base := time.Now().UTC().Truncate(time.Second).Add(-48 * time.Hour)
	dose := func(horas int, resultado string, local *string, anulada bool) {
		t.Helper()
		var em *time.Time
		var por *uuid.UUID
		var motivo *string
		if anulada {
			m := "engano"
			em, por, motivo = &base, &c.Responsavel, &m
		}
		quando := base.Add(time.Duration(horas) * time.Hour)
		c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id,
			resultado, quantidade, local_aplicacao, anulado_em, anulado_por, anulado_motivo)
			VALUES (gen_random_uuid(), $1, 'dose', $2, $3, $3::timestamptz::date, $4, $5, $6, 1, $7, $8, $9, $10)`,
			c.Paciente, c.Cuidadoras[0], quando, id, p, resultado, local, em, por, motivo)
	}
	texto := func(s string) *string { return &s }
	dose(5, "dada", texto("Coxa direita"), false)
	dose(1, "dada", texto("Braço esquerdo"), false) // chegou depois, mas ocorreu antes
	dose(6, "dada", texto("Abdômen"), true)
	dose(7, "recusada", texto("Glúteo"), false)
	dose(8, "dada", nil, false)

	f := c.ficha(t, id)
	if f.UltimoLocal == nil || f.UltimoLocal.LocalAplicacao != "Coxa direita" || !f.UltimoLocal.OcorridoEm.Equal(base.Add(5*time.Hour)) {
		t.Fatalf("último local = %+v, esperado Coxa direita", f.UltimoLocal)
	}
	c.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, id)
	if f := c.ficha(t, id); f.UltimoLocal != nil {
		t.Fatalf("último local = %+v, esperado nulo fora do injetável", f.UltimoLocal)
	}
}

// RF-38
func TestEmbalagemAberta(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, corpo{"validade_aberto_dias": 28})
	if f := c.ficha(t, id); f.EmbalagemAberta != nil {
		t.Fatalf("embalagem = %+v, esperado nula", f.EmbalagemAberta)
	}
	aberta := time.Date(2026, time.March, 2, 15, 0, 0, 0, time.UTC)
	abrir := func(vence any, encerrada *time.Time) uuid.UUID {
		t.Helper()
		embalagem := uuid.New()
		c.executar(t, `INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, vence_em, encerrada_em, autor_id)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`, embalagem, c.Paciente, id, aberta, vence, encerrada, c.Cuidadoras[1])
		return embalagem
	}
	fim := aberta.Add(time.Hour)
	abrir("2026-03-20", &fim)
	emUso := abrir("2026-03-30", nil)
	e := c.ficha(t, id).EmbalagemAberta
	if e == nil || e.ID != emUso || e.VenceEm == nil || *e.VenceEm != "2026-03-30" || !e.AbertaEm.Equal(aberta) ||
		e.EncerradaEm != nil || e.Autor != (pessoa{ID: c.Cuidadoras[1], Nome: "Cuidadora Dois"}) {
		t.Fatalf("embalagem = %+v", e)
	}
	c.executar(t, `UPDATE embalagens_abertas SET vence_em = NULL WHERE id = $1`, emUso)
	if e := c.ficha(t, id).EmbalagemAberta; e == nil || e.VenceEm != nil {
		t.Fatalf("embalagem = %+v, esperado vencimento nulo", e)
	}
}

// RF-19: a ficha traz as prescrições em vigor hoje e as que começam amanhã, com
// o dia no fuso do paciente.
func TestFichaPrescricoes(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	fuso, err := time.LoadLocation("America/Sao_Paulo")
	if err != nil {
		t.Fatal(err)
	}
	// 22h do dia 2 em São Paulo, já dia 3 em UTC.
	agora := time.Date(2026, time.March, 3, 1, 0, 0, 0, time.UTC)
	dia := func(n int) time.Time { return time.Date(2026, time.March, n, 0, 0, 0, 0, time.UTC) }
	com := func(inicio int, resto string) uuid.UUID {
		p := c.prescrever(t, id, dia(inicio))
		if resto != "" {
			c.executar(t, `UPDATE prescricoes SET `+resto+` WHERE id = $1`, p)
		}
		return p
	}
	atual := com(1, `fim = '2026-03-02'`)
	seguinte := com(3, "")
	c.executar(t, `UPDATE prescricoes SET substituida_por = $2 WHERE id = $1`, atual, seguinte)
	c.executar(t, `UPDATE prescricoes SET serie_id = (SELECT serie_id FROM prescricoes WHERE id = $2) WHERE id = $1`, seguinte, atual)
	com(1, `fim = '2026-03-01'`)                    // acabou ontem
	com(4, "")                                      // começa depois de amanhã
	com(3, `fim = '2026-03-02'`)                    // trocada antes de começar
	com(1, `encerrada_em = '2026-03-02T18:00:00Z'`) // trocada com comecar_agora

	var f ficha
	err = banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
		m := acesso.Membro{Usuario: c.Responsavel, Paciente: c.Paciente, Papel: "responsavel", Fuso: fuso}
		r, err := ler(context.Background(), tx, m, id)
		if err != nil {
			return err
		}
		f, err = montarFicha(context.Background(), tx, m, r, agora)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Prescricoes) != 2 || f.Prescricoes[0].ID != atual || f.Prescricoes[1].ID != seguinte {
		t.Fatalf("prescrições = %+v, esperado a atual e a seguinte", f.Prescricoes)
	}
	a, s := f.Prescricoes[0], f.Prescricoes[1]
	if a.TemAnterior || a.Fim == nil || *a.Fim != "2026-03-02" || a.SubstituidaPor == nil || *a.SubstituidaPor != seguinte {
		t.Errorf("atual = %+v", a)
	}
	if !s.TemAnterior || s.Inicio != "2026-03-03" || s.Fim != nil || s.RemedioID != id || s.SerieID != a.SerieID ||
		s.Tipo != "fixa" || s.Quantidade == nil || s.Quantidade.String() != "1" || !slices.Equal(s.Horarios, []string{"20:00"}) ||
		s.HorariosPrimeiroDia != nil || len(s.DiasSemana) != 7 || s.Autor != (pessoa{ID: c.Responsavel, Nome: "Responsável Fictício"}) {
		t.Errorf("seguinte = %+v", s)
	}
}

// O corpo da ficha tem todas as chaves do contrato, inclusive as nulas.
func TestFormaDoContrato(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, corpo{"via": "injetavel"})
	c.prescrever(t, id, amanha(t))
	var f map[string]any
	if err := json.Unmarshal(c.pedir(t, http.MethodGet, c.Responsavel, "/"+id.String(), nil).Body.Bytes(), &f); err != nil {
		t.Fatal(err)
	}
	conferir := func(nome string, objeto map[string]any, chaves string) {
		t.Helper()
		esperadas := strings.Fields(chaves)
		slices.Sort(esperadas)
		if obtidas := slices.Sorted(maps.Keys(objeto)); !slices.Equal(obtidas, esperadas) {
			t.Errorf("%s = %v, esperado %v", nome, obtidas, esperadas)
		}
	}
	conferir("ficha", f, `id nome unidade via rendimento validade_aberto_dias exige_receita prazo_aviso_dias
		saldo_minimo_doses saldo dias_restantes doses_restantes baixo doses_a_conferir saldo_se_a_mais prescricoes embalagem_aberta ultimo_local
		parada sem_registro`)
	conferir("prescrição", f["prescricoes"].([]any)[0].(map[string]any), `id remedio_id serie_id tipo quantidade horarios
		horarios_primeiro_dia dias_semana inicio fim encerrada_em substituida_por intervalo_minimo_min maximo_dia
		orientacao referencia_dia tem_anterior autor`)
	c.parar(t, id, c.Responsavel, haPouco(time.Hour))
	var parado, l map[string]any
	for caminho, destino := range map[string]*map[string]any{"/" + id.String(): &parado, "": &l} {
		if err := json.Unmarshal(c.pedir(t, http.MethodGet, c.Responsavel, caminho, nil).Body.Bytes(), destino); err != nil {
			t.Fatal(err)
		}
	}
	conferir("parada", parado["parada"].(map[string]any), `id autor parado_em motivo desfazer_ate prescricoes`)
	conferir("lista", l, `itens parados`)
	item := l["parados"].([]any)[0].(map[string]any)
	conferir("remédio parado", item, `id nome parada`)
	conferir("resumo da parada", item["parada"].(map[string]any), `id autor parado_em motivo desfazer_ate`)
	if f["saldo"] != "0" || f["rendimento"] != "30" {
		t.Errorf("saldo = %v e rendimento = %v, esperado texto", f["saldo"], f["rendimento"])
	}
}

// RF-20: o segundo relato não baixou. A ficha diz qual é e quanto o saldo mudaria.
func TestDosesAConferir(t *testing.T) {
	c := novoCenario(t)
	id := c.cadastrar(t, nil)
	p := c.prescrever(t, id, amanha(t))
	c.contar(t, id, "10")
	relatar := func(quando string, com *uuid.UUID) uuid.UUID {
		t.Helper()
		r := uuid.New()
		c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, dados, remedio_id, prescricao_id,
				prevista_para, resultado, quantidade, conflito_com)
			VALUES ($1, $2, 'dose', $3, now() + $4::text::interval, current_date, '{}', $5, $6, '2026-03-02T11:00:00Z', 'dada', 1.5, $7)`,
			r, c.Paciente, c.Responsavel, quando, id, p, com)
		return r
	}
	primeira := relatar("1 minute", nil)
	if f := c.ficha(t, id); len(f.DosesAConferir) != 0 || !f.SaldoSeAMais.Equal(f.Saldo) {
		t.Fatalf("sem conflito: %+v, saldo se a mais %s", f.DosesAConferir, f.SaldoSeAMais)
	}
	// A anterior à contagem espera resposta, mas já está na conta (RF-27).
	antiga, nova := relatar("-10 days", &primeira), relatar("2 minutes", &primeira)
	f := c.ficha(t, id)
	if len(f.DosesAConferir) != 2 || f.DosesAConferir[0].RegistroID != antiga || f.DosesAConferir[1].RegistroID != nova ||
		f.DosesAConferir[1].PrescricaoID != p {
		t.Fatalf("doses a conferir = %+v", f.DosesAConferir)
	}
	if f.Saldo.String() != "10" || f.SaldoSeAMais.String() != "8.5" {
		t.Errorf("saldo = %s, se a mais = %s", f.Saldo, f.SaldoSeAMais)
	}
}
