package reposicao

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// agora é o meio-dia de 2026-03-02 em São Paulo, uma segunda-feira.
var agora = time.Date(2026, time.March, 2, 15, 0, 0, 0, time.UTC)

// cenario é uma família com um remédio de prazo 10 dias, sem prescrição.
type cenario struct {
	testebanco.FamiliaFicticia
	pool    *pgxpool.Pool
	remedio uuid.UUID
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) cenario {
	t.Helper()
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool, remedio: uuid.New()}
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30, true, 10)`, c.remedio, c.Paciente)
	return c
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

// fixa cria uma prescrição de uma unidade às 20h. O dia zero é o de `agora`, e
// fim nulo não termina.
func (c cenario) fixa(t *testing.T, inicio int, fim *int) uuid.UUID {
	t.Helper()
	id := uuid.New()
	var ultimo *time.Time
	if fim != nil {
		d := dia(*fim)
		ultimo = &d
	}
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, fim, autor_id)
		VALUES ($1, $2, $3, gen_random_uuid(), 'fixa', 1, '{20:00}', $4, $5, $6)`,
		id, c.Paciente, c.remedio, dia(inicio), ultimo, c.Responsavel)
	return id
}

func (c cenario) seNecessario(t *testing.T, quantidade string, minimo int) {
	t.Helper()
	c.executar(t, `UPDATE remedios SET saldo_minimo_doses = $2 WHERE id = $1`, c.remedio, minimo)
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, inicio, intervalo_minimo_min, maximo_dia, autor_id)
		VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'se_necessario', $3, $4, 60, 4, $5)`,
		c.Paciente, c.remedio, decimal.RequireFromString(quantidade), dia(0), c.Responsavel)
}

// dose grava o relato da dose das 20h de hoje, sem movimento de estoque.
func (c cenario) dose(t *testing.T, prescricao uuid.UUID, resultado string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO registros
		(id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id, prevista_para, resultado, quantidade)
		VALUES ($1, $2, 'dose', $3, $4, $5, $6, $7, $8, $9, 1)`,
		id, c.Paciente, c.Cuidadoras[0], agora, dia(0), c.remedio, prescricao, agora.Add(8*time.Hour), resultado)
	return id
}

func dia(n int) time.Time { return time.Date(2026, time.March, 2+n, 0, 0, 0, 0, time.UTC) }

func ate(n int) *int { return &n }

func (c cenario) contar(t *testing.T, quantidade string, quando time.Time) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		_, err := estoque.Contar(ctx, tx, estoque.Contagem{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio,
			Quantidade: decimal.RequireFromString(quantidade), OcorridoEm: quando, Autor: c.Responsavel,
		})
		return err
	})
}

func (c cenario) comprar(t *testing.T, quantidade string) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := estoque.Travar(ctx, tx, c.Paciente, c.remedio); err != nil {
			return err
		}
		err := estoque.Mover(ctx, tx, estoque.Movimento{
			ID: uuid.New(), Paciente: c.Paciente, Remedio: c.remedio, Quantidade: decimal.RequireFromString(quantidade),
			Motivo: estoque.Entrada, OcorridoEm: agora, Autor: c.Responsavel,
		})
		if err != nil {
			return err
		}
		return Comprar(ctx, tx, c.Paciente, c.remedio, agora)
	})
}

func (c cenario) naTransacao(t *testing.T, fn func(context.Context, pgx.Tx) error) {
	t.Helper()
	if err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error { return fn(t.Context(), tx) }); err != nil {
		t.Fatal(err)
	}
}

func (c cenario) avaliar(t *testing.T) {
	t.Helper()
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		return Avaliar(ctx, tx, c.Paciente, c.remedio, agora)
	})
}

// conferir compara as situações gravadas do remédio, em ordem alfabética.
func (c cenario) conferir(t *testing.T, esperadas ...string) {
	t.Helper()
	linhas, err := c.pool.Query(t.Context(), `SELECT situacao FROM reposicoes WHERE remedio_id = $1 ORDER BY situacao`, c.remedio)
	if err != nil {
		t.Fatal(err)
	}
	obtidas, err := pgx.CollectRows(linhas, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(obtidas, esperadas) {
		t.Fatalf("reposições = %v, esperado %v", obtidas, esperadas)
	}
}

// emCurso devolve o id da reposição em curso do remédio.
func (c cenario) emCurso(t *testing.T) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := c.pool.QueryRow(t.Context(), `SELECT id FROM reposicoes
		WHERE remedio_id = $1 AND situacao IN ('aberta', 'receita_solicitada')`, c.remedio).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// conferirAvisos exige `porPessoa` avisos para cada um dos quatro membros.
func (c cenario) conferirAvisos(t *testing.T, porPessoa int) {
	t.Helper()
	var total, pessoas int
	err := c.pool.QueryRow(t.Context(), `SELECT count(*), count(DISTINCT destinatario_id) FROM notificacoes
		WHERE paciente_id = $1 AND tipo = 'reposicao_aberta'`, c.Paciente).Scan(&total, &pessoas)
	if err != nil {
		t.Fatal(err)
	}
	if total != 4*porPessoa || (porPessoa > 0 && pessoas != 4) {
		t.Fatalf("avisos = %d para %d pessoas, esperado %d por pessoa", total, pessoas, porPessoa)
	}
}

// RF-09
func TestAbreUma(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.avaliar(t)
	c.avaliar(t)
	c.conferir(t, "aberta")
	c.conferirAvisos(t, 1)
}

// RF-09
func TestAvaliacaoSimultanea(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	primeira, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = primeira.Rollback(context.Background()) }()
	if err := Avaliar(t.Context(), primeira, c.Paciente, c.remedio, agora); err != nil {
		t.Fatal(err)
	}

	var segunda error
	var espera sync.WaitGroup
	espera.Go(func() {
		segunda = banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) error {
			return Avaliar(t.Context(), tx, c.Paciente, c.remedio, agora)
		})
	})
	c.esperarTrava(t)
	if err := primeira.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	if segunda != nil {
		t.Fatal(segunda)
	}
	c.conferir(t, "aberta")
	c.conferirAvisos(t, 1)
}

// esperarTrava volta quando outra conexão está parada numa trava.
func (c cenario) esperarTrava(t *testing.T) {
	t.Helper()
	for range 200 {
		var parada bool
		err := c.pool.QueryRow(t.Context(), `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock')`).Scan(&parada)
		if err != nil {
			t.Fatal(err)
		}
		if parada {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("a segunda transação não esperou a primeira")
}

// RF-09
func TestCompraInsuficiente(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.avaliar(t)
	antiga := c.emCurso(t)
	c.comprar(t, "5")
	c.conferir(t, "aberta", "comprada")
	if c.emCurso(t) == antiga {
		t.Fatal("a reposição antiga continua em curso")
	}
	c.avaliar(t)
	c.conferir(t, "aberta", "comprada")
	c.conferirAvisos(t, 2)
}

// RF-09
func TestCompraSuficiente(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.avaliar(t)
	c.comprar(t, "30")
	c.avaliar(t)
	c.conferir(t, "comprada")
	c.conferirAvisos(t, 1)
}

// RF-09
func TestReceitaContaComoCurso(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.avaliar(t)
	h := api(t, c.pool)
	caminho := "/" + c.emCurso(t).String() + "/receita"
	r := lerItem(t, pedir(t, c.pool, h, http.MethodPost, c.Cuidadoras[0], c.Paciente, caminho))
	if r.Situacao != "receita_solicitada" || !r.SituacaoDesde.After(agora) {
		t.Fatalf("reposição = %+v", r)
	}
	repetida := lerItem(t, pedir(t, c.pool, h, http.MethodPost, c.Cuidadoras[1], c.Paciente, caminho))
	if !repetida.SituacaoDesde.Equal(r.SituacaoDesde) {
		t.Fatalf("a repetição alterou situacao_desde: %v, antes %v", repetida.SituacaoDesde, r.SituacaoDesde)
	}
	c.avaliar(t)
	c.conferir(t, "receita_solicitada")
	c.conferirAvisos(t, 1)
}

// RF-09
func TestDispensada(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.avaliar(t)
	c.contar(t, "30", agora)
	c.avaliar(t)
	c.conferir(t, "dispensada")
}

// RF-09: o saldo que sobra hoje já desconta a dose que ainda vai ser dada.
func TestDosePendenteDescontada(t *testing.T) {
	c := novoCenario(t)
	p := c.fixa(t, 0, nil)
	c.contar(t, "12", agora.Add(-time.Hour))
	c.avaliar(t)
	c.conferir(t) // 12 menos a pendente dão 11 dias

	c.contar(t, "11", agora)
	c.avaliar(t)
	c.conferir(t, "aberta") // 11 menos a pendente dão 10 dias

	// RF-30: a recusada ainda pode ser dada, então segue descontada.
	c.dose(t, p, "recusada")
	c.avaliar(t)
	c.conferir(t, "aberta")

	c.dose(t, p, "dada")
	c.avaliar(t)
	c.conferir(t, "dispensada") // sem pendente, 11 dias
}

// RF-09: a dose variável pendente vale a parte dela na referência do dia.
func TestVariavelPendente(t *testing.T) {
	c := novoCenario(t)
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, referencia_dia, horarios, inicio, autor_id)
		VALUES ($1, $2, $3, gen_random_uuid(), 'variavel', 2, '{08:00,20:00}', $4, $5)`,
		id, c.Paciente, c.remedio, dia(0), c.Responsavel)
	c.dose(t, id, "dada")
	c.contar(t, "23", agora)
	c.avaliar(t)
	c.conferir(t) // 23 menos 1 dão 11 dias
	c.contar(t, "22", agora.Add(time.Minute))
	c.avaliar(t)
	c.conferir(t, "aberta") // 22 menos 1 dão 10 dias
}

// RF-09: sem prescrição em vigor, vale a que começa dentro do prazo.
func TestPrescricaoQueVaiComecar(t *testing.T) {
	casos := []struct {
		nome       string
		inicio     int
		fim        *int
		saldo      string
		esperadas  []string
		descartada bool
	}{
		{"zerado no prazo", 10, nil, "0", []string{"aberta"}, false},
		{"zerado fora do prazo", 12, nil, "0", nil, false},
		{"com saldo", 5, nil, "11", nil, false},
		{"saldo cobre o tratamento", 5, ate(7), "3", nil, false},
		{"saldo não cobre o tratamento", 5, ate(7), "2", []string{"aberta"}, false},
		{"trocada antes de começar", 5, ate(4), "0", nil, false},
		{"encerrada antes de começar", 5, nil, "0", nil, true},
	}
	pool := testebanco.Novo(t)
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			p := c.fixa(t, caso.inicio, caso.fim)
			if caso.descartada {
				c.executar(t, `UPDATE prescricoes SET encerrada_em = $2 WHERE id = $1`, p, agora)
			}
			c.contar(t, caso.saldo, agora)
			c.avaliar(t)
			c.conferir(t, caso.esperadas...)
		})
	}
}

// RF-09: duas prescrições que começam no mesmo dia somam o consumo.
func TestDuasComecamJuntas(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 5, nil)
	c.contar(t, "10", agora)
	c.avaliar(t)
	c.conferir(t) // uma por dia, acaba no dia 14
	c.fixa(t, 5, nil)
	c.avaliar(t)
	c.conferir(t, "aberta") // duas por dia, acaba no dia 9
}

// RF-09: a prescrição só se necessário em vigor não esconde a fixa que vem.
func TestSeNecessarioNaoEscondeAFutura(t *testing.T) {
	c := novoCenario(t)
	c.seNecessario(t, "1", 1)
	c.contar(t, "3", agora)
	c.avaliar(t)
	c.conferir(t)
	c.fixa(t, 5, nil)
	c.avaliar(t)
	c.conferir(t, "aberta")
}

// RF-21
func TestSaldoMinimo(t *testing.T) {
	c := novoCenario(t)
	c.seNecessario(t, "2", 3)
	c.contar(t, "7", agora)
	c.avaliar(t)
	c.conferir(t)
	c.contar(t, "5", agora.Add(time.Minute))
	c.avaliar(t)
	c.conferir(t, "aberta")

	itens := lerLista(t, pedir(t, c.pool, api(t, c.pool), http.MethodGet, c.Responsavel, c.Paciente, ""))
	if len(itens) != 1 || itens[0].DiasRestantes != nil || itens[0].DosesRestantes == nil || *itens[0].DosesRestantes != 2 {
		t.Fatalf("itens = %+v, esperado 2 doses e dias nulo", itens)
	}
}

// RF-09: às 22h em São Paulo já é o dia seguinte em UTC.
func TestDiaNoFusoDoPaciente(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, ate(1)) // hoje e amanhã
	c.contar(t, "1", agora)
	c.naTransacao(t, func(ctx context.Context, tx pgx.Tx) error {
		return Avaliar(ctx, tx, c.Paciente, c.remedio, time.Date(2026, time.March, 3, 1, 0, 0, 0, time.UTC))
	})
	c.conferir(t, "aberta") // a pendente de hoje leva o último, e falta o de amanhã
}

// RF-09
func TestAssumir(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.contar(t, "4", agora)
	c.avaliar(t)
	h := api(t, c.pool)
	id := c.emCurso(t)

	antes := lerLista(t, pedir(t, c.pool, h, http.MethodGet, c.Responsavel, c.Paciente, ""))
	if len(antes) != 1 || antes[0].Responsavel != nil {
		t.Fatalf("lista = %+v, esperado um item sem responsável", antes)
	}
	r := lerItem(t, pedir(t, c.pool, h, http.MethodPost, c.Cuidadoras[1], c.Paciente, "/"+id.String()+"/assumir"))
	if r.Responsavel == nil || r.Responsavel.ID != c.Cuidadoras[1] {
		t.Fatalf("resposta = %+v", r)
	}
	for _, usuario := range []uuid.UUID{c.Responsavel, c.Cuidadoras[0], c.Cuidadoras[1], c.Cuidadoras[2]} {
		itens := lerLista(t, pedir(t, c.pool, h, http.MethodGet, usuario, c.Paciente, ""))
		if len(itens) != 1 {
			t.Fatalf("itens = %+v", itens)
		}
		i := itens[0]
		if i.ID != id || i.RemedioID != c.remedio || i.RemedioNome != "Remédio fictício" || !i.ExigeReceita ||
			i.Situacao != "aberta" || !i.SituacaoDesde.Equal(agora) || i.DosesRestantes != nil ||
			i.Responsavel == nil || i.Responsavel.ID != c.Cuidadoras[1] || i.Responsavel.Nome != "Cuidadora Dois" {
			t.Errorf("item = %+v", i)
		}
	}
	// Outra pessoa assume no lugar.
	r = lerItem(t, pedir(t, c.pool, h, http.MethodPost, c.Responsavel, c.Paciente, "/"+id.String()+"/assumir"))
	if r.Responsavel == nil || r.Responsavel.ID != c.Responsavel {
		t.Fatalf("resposta = %+v", r)
	}
}

// RF-02
func TestOutroPaciente(t *testing.T) {
	a := novoCenario(t)
	b := cenarioEm(t, a.pool)
	b.fixa(t, 0, nil)
	b.avaliar(t)
	h := api(t, a.pool)
	for _, acao := range []string{"/assumir", "/receita"} {
		conferir404(t, pedir(t, a.pool, h, http.MethodPost, a.Responsavel, a.Paciente, "/"+b.emCurso(t).String()+acao))
		conferir404(t, pedir(t, a.pool, h, http.MethodPost, a.Responsavel, a.Paciente, "/nao-e-id"+acao))
	}
	if itens := lerLista(t, pedir(t, a.pool, h, http.MethodGet, a.Responsavel, a.Paciente, "")); len(itens) != 0 {
		t.Fatalf("lista = %+v, esperado vazia", itens)
	}
	itens := lerLista(t, pedir(t, a.pool, h, http.MethodGet, b.Responsavel, b.Paciente, ""))
	if len(itens) != 1 || itens[0].Responsavel != nil || itens[0].Situacao != "aberta" {
		t.Fatalf("a reposição da outra família mudou: %+v", itens)
	}
}

// RF-02: remédio de outra família volta 404 e não altera a reposição dela.
func TestRemedioDeOutroPaciente(t *testing.T) {
	a := novoCenario(t)
	b := cenarioEm(t, a.pool)
	b.fixa(t, 0, nil)
	funcoes := map[string]func(context.Context, pgx.Tx, uuid.UUID, uuid.UUID, time.Time) error{
		"Avaliar": Avaliar, "Comprar": Comprar,
	}
	conferirRecusa := func(nome string) {
		err := banco.EmTransacao(t.Context(), a.pool, func(tx pgx.Tx) error {
			return funcoes[nome](t.Context(), tx, a.Paciente, b.remedio, agora)
		})
		if err == nil || err.Error() != "nao_encontrado" {
			t.Fatalf("%s: erro = %v, esperado nao_encontrado", nome, err)
		}
	}
	conferirRecusa("Avaliar")
	b.conferir(t)
	b.avaliar(t)
	conferirRecusa("Comprar")
	b.conferir(t, "aberta")
	a.conferirAvisos(t, 0)
}

// RF-09
func TestEncerradaVolta404(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, nil)
	c.avaliar(t)
	id := c.emCurso(t)
	c.comprar(t, "30")
	h := api(t, c.pool)
	for _, acao := range []string{"/assumir", "/receita"} {
		conferir404(t, pedir(t, c.pool, h, http.MethodPost, c.Responsavel, c.Paciente, "/"+id.String()+acao))
	}
	w := pedir(t, c.pool, h, http.MethodGet, c.Responsavel, c.Paciente, "")
	if strings.TrimSpace(w.Body.String()) != `{"itens":[]}` {
		t.Fatalf("lista = %s", w.Body)
	}
}

// api monta as rotas atrás da sessão e do Proteger de verdade.
func api(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, s.Autenticar(acesso.Proteger(pool, rota)))
	}
	return mux
}

func pedir(t *testing.T, pool *pgxpool.Pool, h http.Handler, metodo string, usuario, paciente uuid.UUID, resto string) *httptest.ResponseRecorder {
	t.Helper()
	token := uuid.NewString()
	_, err := pool.Exec(t.Context(),
		`INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(metodo, "/api/pacientes/"+paciente.String()+"/reposicoes"+resto, nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func lerItem(t *testing.T, w *httptest.ResponseRecorder) item {
	t.Helper()
	var i item
	decodificar(t, w, &i)
	return i
}

func lerLista(t *testing.T, w *httptest.ResponseRecorder) []item {
	t.Helper()
	var l lista
	decodificar(t, w, &l)
	return l.Itens
}

func decodificar(t *testing.T, w *httptest.ResponseRecorder, destino any) {
	t.Helper()
	if w.Code != http.StatusOK {
		t.Fatalf("resposta = %d %s, esperado 200", w.Code, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), destino); err != nil {
		t.Fatal(err)
	}
}

func conferir404(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), `"nao_encontrado"`) {
		t.Fatalf("resposta = %d %s, esperado 404 nao_encontrado", w.Code, w.Body)
	}
}

// RF-09: a fixa que vem depois não esconde a só se necessário dentro do prazo.
func TestFuturaNaoEscondeSeNecessario(t *testing.T) {
	casos := map[string]struct {
		quantidade string
		fixa       int
		saldo      string
	}{
		"fixa fora do prazo":      {"1", 30, "0"},
		"as duas dentro do prazo": {"20", 8, "15"},
	}
	pool := testebanco.Novo(t)
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			c := cenarioEm(t, pool)
			c.seNecessario(t, caso.quantidade, 1)
			c.executar(t, `UPDATE prescricoes SET inicio = $2 WHERE remedio_id = $1`, c.remedio, dia(5))
			c.fixa(t, caso.fixa, nil)
			c.contar(t, caso.saldo, agora)
			c.avaliar(t)
			c.conferir(t, "aberta")
		})
	}
}

// RF-09: a dose que aumenta em poucos dias conta com o consumo novo.
func TestTrocaPorDoseMaior(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, ate(3))
	maior := c.fixa(t, 4, nil)
	c.executar(t, `UPDATE prescricoes SET quantidade = 4 WHERE id = $1`, maior)
	c.contar(t, "15", agora)
	c.avaliar(t)
	c.conferir(t, "aberta") // 3 até o dia 3 e 4 por dia depois: acaba no dia 6
}

// RF-09: no último dia do tratamento, o saldo que não paga a dose de hoje avisa.
func TestFaltaNaDoseDeHoje(t *testing.T) {
	c := novoCenario(t)
	c.fixa(t, 0, ate(0))
	c.contar(t, "1", agora)
	c.avaliar(t)
	c.conferir(t)
	c.contar(t, "0.5", agora.Add(time.Minute))
	c.avaliar(t)
	c.conferir(t, "aberta")
}

// RF-09: a passagem dos dias abre a reposição uma vez, com o prazo inteiro de
// antecedência, e nunca a dispensa sem compra nem contagem.
func TestNaoAlternaComOsDias(t *testing.T) {
	const prazo = 10
	fixa := func(quantidade string, inicio, fim int, dias ...time.Weekday) prescricao {
		p := agenda.Prescricao{
			Tipo: agenda.Fixa, Quantidade: decimal.RequireFromString(quantidade),
			Horarios: []agenda.Horario{{Hora: 8}}, Inicio: dia(inicio), DiasSemana: dias,
		}
		if fim >= 0 {
			ultimo := dia(fim)
			p.Fim = &ultimo
		}
		if len(dias) == 0 {
			p.DiasSemana = []time.Weekday{0, 1, 2, 3, 4, 5, 6}
		}
		return prescricao{Prescricao: p}
	}
	seNecessario := func(inicio, fim int) prescricao {
		p := agenda.Prescricao{Tipo: agenda.SeNecessario, Quantidade: decimal.NewFromInt(1), Inicio: dia(inicio)}
		if fim >= 0 {
			ultimo := dia(fim)
			p.Fim = &ultimo
		}
		return prescricao{Prescricao: p}
	}
	casos := map[string]struct {
		saldo string // depois das doses do dia zero
		ps    []prescricao
		abre  int // primeiro dia com a reposição aberta, ou -1
	}{
		"diária sem fim":                 {"30", []prescricao{fixa("1", 0, -1)}, 20},
		"coberta até o fim":              {"15", []prescricao{fixa("1", 0, 15)}, -1},
		"falta um no fim":                {"14", []prescricao{fixa("1", 0, 15)}, 4},
		"só se necessário no dia 5":      {"3", []prescricao{fixa("1", 0, 3), seNecessario(5, -1)}, 0},
		"só se necessário no dia 13":     {"12", []prescricao{fixa("1", 0, 12), seNecessario(13, -1)}, 3},
		"só se necessário termina antes": {"9", []prescricao{fixa("1", 0, 9), seNecessario(0, 3)}, -1},
		"intervalo entre fixas":          {"8", []prescricao{fixa("1", 0, 3), fixa("1", 20, -1)}, 14},
		"troca por dose menor":           {"30", []prescricao{fixa("4", 0, 3), fixa("1", 4, -1)}, 11},
		"troca por dose maior":           {"32", []prescricao{fixa("1", 0, 3), fixa("4", 4, -1)}, 0},
		"uma vez por semana, sem fim":    {"4", []prescricao{fixa("1", 0, -1, time.Monday)}, 21},
		"uma vez por semana, com troca":  {"4", []prescricao{fixa("1", 0, 13, time.Monday), fixa("1", 14, -1, time.Monday)}, 21},
	}
	minimo := int32(1)
	r := repository.Remedio{PrazoAvisoDias: prazo, SaldoMinimoDoses: &minimo}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			saldo, abriu := decimal.RequireFromString(caso.saldo), -1
			for n := range 60 {
				if n > 0 { // as doses do dia são dadas
					for _, p := range caso.ps {
						for range agenda.DosesDoDia(p.Prescricao, dia(n), time.UTC) {
							saldo = saldo.Sub(p.Quantidade)
						}
					}
				}
				if saldo.IsNegative() {
					if abriu < 0 {
						t.Fatalf("acabou no dia %d sem abrir", n)
					}
					break
				}
				switch baixo := prever(saldo, r, caso.ps, dia(n), time.UTC).Baixo; {
				case baixo && abriu < 0:
					abriu = n
				case !baixo && abriu >= 0:
					t.Fatalf("abriu no dia %d e foi dispensada no dia %d", abriu, n)
				}
			}
			if abriu != caso.abre {
				t.Errorf("abriu no dia %d, esperado %d", abriu, caso.abre)
			}
		})
	}
}

// RF-08: sem dose com horário amanhã, os dias mostrados são os do próximo
// início dentro do prazo, e as que começam juntas somam o consumo.
func TestDiasDaQueVaiComecar(t *testing.T) {
	fixa := func(inicio int) prescricao {
		return prescricao{Prescricao: agenda.Prescricao{
			Tipo: agenda.Fixa, Quantidade: decimal.NewFromInt(1), Horarios: []agenda.Horario{{Hora: 8}},
			DiasSemana: []time.Weekday{0, 1, 2, 3, 4, 5, 6}, Inicio: dia(inicio),
		}}
	}
	casos := map[string]struct {
		ps   []prescricao
		dias *int
	}{
		"duas começam juntas":  {[]prescricao{fixa(5), fixa(5)}, ate(8)},
		"a segunda vem depois": {[]prescricao{fixa(5), fixa(7)}, ate(16)},
		"fora do prazo":        {[]prescricao{fixa(11)}, nil},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			dias := prever(decimal.NewFromInt(16), repository.Remedio{PrazoAvisoDias: 10}, caso.ps, dia(0), time.UTC).Dias
			if (dias == nil) != (caso.dias == nil) || dias != nil && *dias != *caso.dias {
				t.Errorf("dias = %v, esperado %v", dias, caso.dias)
			}
		})
	}
}
