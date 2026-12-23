package armario

import (
	"encoding/json"
	"fmt"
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

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// ontem evita a hora futura, que a rota recusa.
var ontem = time.Now().UTC().Add(-24 * time.Hour).Truncate(time.Second)

// cenario é uma família com um remédio de rendimento 30 e prazo 10 dias.
type cenario struct {
	testebanco.FamiliaFicticia
	pool    *pgxpool.Pool
	api     http.Handler
	remedio uuid.UUID
}

func novoCenario(t *testing.T) cenario {
	t.Helper()
	return cenarioEm(t, testebanco.Novo(t))
}

func cenarioEm(t *testing.T, pool *pgxpool.Pool) cenario {
	t.Helper()
	c := cenario{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool}
	c.remedio = c.novoRemedio(t)
	s := conta.Novo(pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range Rotas(pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, s.Autenticar(acesso.Proteger(pool, rota)))
	}
	c.api = mux
	return c
}

func (c cenario) novoRemedio(t *testing.T) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30, true, 10)`, id, c.Paciente)
	return id
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func (c cenario) rendimento(t *testing.T, valor string) {
	t.Helper()
	c.executar(t, `UPDATE remedios SET rendimento = $2::text::numeric WHERE id = $1`, c.remedio, valor)
}

// prescrever cria o consumo de uma unidade por dia, a partir de amanhã.
func (c cenario) prescrever(t *testing.T) {
	t.Helper()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
		VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), 'fixa', 1, '{20:00}',
		        (now() AT TIME ZONE 'America/Sao_Paulo')::date + 1, $3)`, c.Paciente, c.remedio, c.Responsavel)
}

func (c cenario) abrirReposicao(t *testing.T) {
	t.Helper()
	c.executar(t, `INSERT INTO reposicoes (paciente_id, remedio_id) VALUES ($1, $2)`, c.Paciente, c.remedio)
}

func (c cenario) contarLinhas(t *testing.T, tabela string) int {
	t.Helper()
	var n int
	if err := c.pool.QueryRow(t.Context(), `SELECT count(*) FROM `+tabela).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// conferirReposicoes compara as situações do remédio, em ordem alfabética.
func (c cenario) conferirReposicoes(t *testing.T, esperadas ...string) {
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

func (c cenario) sessao(t *testing.T, usuario uuid.UUID) string {
	t.Helper()
	token := uuid.NewString()
	c.executar(t, `INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	return token
}

func (c cenario) enviar(token, remedio, rota, corpo string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost,
		"/api/pacientes/"+c.Paciente.String()+"/remedios/"+remedio+"/"+rota, strings.NewReader(corpo))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	c.api.ServeHTTP(w, r)
	return w
}

// pedir envia como a primeira cuidadora, para o remédio do cenário.
func (c cenario) pedir(t *testing.T, rota, corpo string) *httptest.ResponseRecorder {
	t.Helper()
	return c.enviar(c.sessao(t, c.Cuidadoras[0]), c.remedio.String(), rota, corpo)
}

func corpoEntrada(id uuid.UUID, embalagens int, quando time.Time) string {
	return fmt.Sprintf(`{"id":%q,"embalagens":%d,"ocorrido_em":%q}`, id, embalagens, quando.Format(time.RFC3339))
}

func corpoContagem(id uuid.UUID, quando time.Time, resto string) string {
	return fmt.Sprintf(`{"id":%q,"ocorrido_em":%q,%s}`, id, quando.Format(time.RFC3339), resto)
}

func corpoAbertura(id uuid.UUID, quando time.Time) string {
	return fmt.Sprintf(`{"id":%q,"aberta_em":%q}`, id, quando.Format(time.RFC3339))
}

// conferir compara o corpo inteiro, com os nomes de campo do contrato.
func conferir(t *testing.T, w *httptest.ResponseRecorder, status int, esperado string) {
	t.Helper()
	if w.Code != status || strings.TrimSpace(w.Body.String()) != esperado {
		t.Fatalf("resposta = %d %s\nesperado   %d %s", w.Code, w.Body, status, esperado)
	}
}

func conferirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	var e struct{ Codigo, Detalhe string }
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	if w.Code != status || e.Codigo != codigo || e.Detalhe != detalhe {
		t.Fatalf("resposta = %d %s, esperado %d %s %q", w.Code, w.Body, status, codigo, detalhe)
	}
}

func TestEntradaEmEmbalagens(t *testing.T) {
	c := novoCenario(t)
	id := uuid.New()
	conferir(t, c.pedir(t, "entradas", corpoEntrada(id, 2, ontem)), http.StatusCreated,
		fmt.Sprintf(`{"id":%q,"quantidade":"60","saldo":"60","dias_restantes":null}`, id))
	var autor uuid.UUID
	var quando time.Time
	err := c.pool.QueryRow(t.Context(), `SELECT autor_id, ocorrido_em FROM movimentos_estoque WHERE id = $1 AND motivo = 'entrada'`, id).
		Scan(&autor, &quando)
	if err != nil || autor != c.Cuidadoras[0] || !quando.Equal(ontem) {
		t.Fatalf("autor = %v, ocorrido_em = %v, erro = %v", autor, quando, err)
	}
}

// RF-07
func TestEntradaRepetida(t *testing.T) {
	c := novoCenario(t)
	c.abrirReposicao(t)
	id := uuid.New()
	corpo := corpoEntrada(id, 2, ontem)
	esperado := fmt.Sprintf(`{"id":%q,"quantidade":"60","saldo":"60","dias_restantes":null}`, id)
	conferir(t, c.pedir(t, "entradas", corpo), http.StatusCreated, esperado)

	// A repetição atrasada não encerra a reposição que abriu depois, e o
	// rendimento novo não altera o que entrou.
	c.abrirReposicao(t)
	c.rendimento(t, "10")
	conferir(t, c.pedir(t, "entradas", corpo), http.StatusOK, esperado)
	c.conferirReposicoes(t, "aberta", "comprada")
	if n := c.contarLinhas(t, "movimentos_estoque"); n != 1 {
		t.Fatalf("movimentos = %d, esperado 1", n)
	}
}

// RF-07: os envios do mesmo id chegam juntos, e só um grava.
func TestEntradaRepetidaAoMesmoTempo(t *testing.T) {
	c := novoCenario(t)
	corpo, token := corpoEntrada(uuid.New(), 2, ontem), c.sessao(t, c.Cuidadoras[0])
	codigos := make([]int, 4)
	var espera sync.WaitGroup
	for i := range codigos {
		espera.Go(func() { codigos[i] = c.enviar(token, c.remedio.String(), "entradas", corpo).Code })
	}
	espera.Wait()
	slices.Sort(codigos)
	if !slices.Equal(codigos, []int{200, 200, 200, 201}) {
		t.Fatalf("códigos = %v", codigos)
	}
}

// RF-07: id de outro autor, remédio, paciente ou tipo de movimento volta 409.
func TestIdEmUso(t *testing.T) {
	a := novoCenario(t)
	b := cenarioEm(t, a.pool)
	outroRemedio := a.novoRemedio(t).String()
	corpos := map[string]func(uuid.UUID) string{
		"entradas":  func(id uuid.UUID) string { return corpoEntrada(id, 1, ontem) },
		"contagens": func(id uuid.UUID) string { return corpoContagem(id, ontem, `"quantidade":"5"`) },
		"aberturas": func(id uuid.UUID) string { return corpoAbertura(id, ontem) },
	}
	for rota, montar := range corpos {
		t.Run(rota, func(t *testing.T) {
			corpo := montar(uuid.New())
			if w := a.pedir(t, rota, corpo); w.Code != http.StatusCreated {
				t.Fatalf("resposta = %d %s", w.Code, w.Body)
			}
			movimentos, embalagens := a.contarLinhas(t, "movimentos_estoque"), a.contarLinhas(t, "embalagens_abertas")
			autor := a.sessao(t, a.Cuidadoras[0])
			conferirErro(t, a.enviar(a.sessao(t, a.Cuidadoras[1]), a.remedio.String(), rota, corpo), 409, "id_em_uso", "")
			conferirErro(t, a.enviar(autor, outroRemedio, rota, corpo), 409, "id_em_uso", "")
			conferirErro(t, b.pedir(t, rota, corpo), 409, "id_em_uso", "")
			if a.contarLinhas(t, "movimentos_estoque") != movimentos || a.contarLinhas(t, "embalagens_abertas") != embalagens {
				t.Fatal("o envio recusado gravou")
			}
		})
	}
	t.Run("entrada e contagem", func(t *testing.T) {
		id := uuid.New()
		a.pedir(t, "entradas", corpos["entradas"](id))
		conferirErro(t, a.pedir(t, "contagens", corpos["contagens"](id)), 409, "id_em_uso", "")
	})
}

// RF-07: a trava é por remédio. O mesmo id em dois remédios ao mesmo tempo só
// esbarra na chave primária, e ainda assim volta 409.
func TestIdEmUsoSimultaneo(t *testing.T) {
	c := novoCenario(t)
	outro := c.novoRemedio(t)
	for rota, caso := range map[string]struct{ sql, corpo string }{
		"entradas": {`INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
			VALUES ($1, $2, $3, 1, 'entrada', now(), $4)`, `{"id":%q,"embalagens":1,"ocorrido_em":%q}`},
		"aberturas": {`INSERT INTO embalagens_abertas (id, paciente_id, remedio_id, aberta_em, autor_id)
			VALUES ($1, $2, $3, now(), $4)`, `{"id":%q,"aberta_em":%q}`},
	} {
		t.Run(rota, func(t *testing.T) {
			id, token := uuid.New(), c.sessao(t, c.Cuidadoras[0])
			tx, err := c.pool.Begin(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = tx.Rollback(t.Context()) }()
			if _, err := tx.Exec(t.Context(), caso.sql, id, c.Paciente, outro, c.Cuidadoras[0]); err != nil {
				t.Fatal(err)
			}
			var w *httptest.ResponseRecorder
			var espera sync.WaitGroup
			espera.Go(func() {
				w = c.enviar(token, c.remedio.String(), rota, fmt.Sprintf(caso.corpo, id, ontem.Format(time.RFC3339)))
			})
			c.esperarTrava(t)
			if err := tx.Commit(t.Context()); err != nil {
				t.Fatal(err)
			}
			espera.Wait()
			conferirErro(t, w, 409, "id_em_uso", "")
		})
	}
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
	t.Error("o envio não esperou a outra transação")
}

// RF-09
func TestEntradaEncerraReposicao(t *testing.T) {
	c := novoCenario(t)
	c.prescrever(t)
	c.abrirReposicao(t)
	id := uuid.New()
	conferir(t, c.pedir(t, "entradas", corpoEntrada(id, 1, ontem)), http.StatusCreated,
		fmt.Sprintf(`{"id":%q,"quantidade":"30","saldo":"30","dias_restantes":30}`, id))
	c.conferirReposicoes(t, "comprada")
}

// RF-09: a contagem avalia a reposição nos dois sentidos.
func TestContagemAvaliaReposicao(t *testing.T) {
	c := novoCenario(t)
	c.prescrever(t)
	c.pedir(t, "contagens", corpoContagem(uuid.New(), ontem, `"quantidade":"5"`))
	c.conferirReposicoes(t, "aberta")
	c.pedir(t, "contagens", corpoContagem(uuid.New(), ontem.Add(time.Hour), `"quantidade":"50"`))
	c.conferirReposicoes(t, "dispensada")
}

func TestContagemPorFracao(t *testing.T) {
	c := novoCenario(t)
	casos := []struct{ rendimento, corpo, quantidade string }{
		{"400", `"fechadas":1,"fracao":"tres_quartos"`, "700"},
		{"400", `"fechadas":0,"fracao":"cheio"`, "400"},
		{"400", `"fechadas":2,"fracao":"metade"`, "1000"},
		{"400", `"fechadas":0,"fracao":"um_quarto"`, "100"},
		{"400", `"fechadas":0,"fracao":"vazio"`, "0"},
		{"0.501", `"fechadas":0,"fracao":"um_quarto"`, "0.125"}, // 0,12525 em três casas
	}
	for i, caso := range casos {
		c.rendimento(t, caso.rendimento)
		w := c.pedir(t, "contagens", corpoContagem(uuid.New(), ontem.Add(time.Duration(i)*time.Minute), caso.corpo))
		var g contagemGravada
		if err := json.Unmarshal(w.Body.Bytes(), &g); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusCreated || g.Quantidade.String() != caso.quantidade || g.Saldo.String() != caso.quantidade {
			t.Errorf("%s de %s = %d %s, esperado %s", caso.corpo, caso.rendimento, w.Code, w.Body, caso.quantidade)
		}
	}
}

func TestContagemPorUnidade(t *testing.T) {
	c := novoCenario(t)
	c.pedir(t, "entradas", corpoEntrada(uuid.New(), 1, ontem.Add(-time.Hour)))
	id := uuid.New()
	conferir(t, c.pedir(t, "contagens", corpoContagem(id, ontem, `"quantidade":"17"`)), http.StatusCreated,
		fmt.Sprintf(`{"id":%q,"quantidade":"17","diferenca":"-13","saldo":"17","dias_restantes":null}`, id))
}

// RF-07: a repetição mantém a diferença da hora da gravação, com o saldo atual.
func TestContagemRepetida(t *testing.T) {
	c := novoCenario(t)
	contar := func(id uuid.UUID, quando time.Time, quantidade string) *httptest.ResponseRecorder {
		return c.pedir(t, "contagens", corpoContagem(id, quando, `"quantidade":"`+quantidade+`"`))
	}
	c.pedir(t, "entradas", corpoEntrada(uuid.New(), 3, ontem.Add(-4*time.Hour)))
	contar(uuid.New(), ontem.Add(-3*time.Hour), "10")
	c.pedir(t, "entradas", corpoEntrada(uuid.New(), 1, ontem.Add(-2*time.Hour))) // o app tem 40
	c.pedir(t, "entradas", corpoEntrada(uuid.New(), 1, ontem.Add(time.Hour)))    // depois da contagem

	id := uuid.New()
	conferir(t, contar(id, ontem, "17"), http.StatusCreated,
		fmt.Sprintf(`{"id":%q,"quantidade":"17","diferenca":"-23","saldo":"47","dias_restantes":null}`, id))
	// Um movimento anterior chega atrasado, e outra embalagem entra depois.
	c.pedir(t, "entradas", corpoEntrada(uuid.New(), 1, ontem.Add(-time.Hour)))
	c.pedir(t, "entradas", corpoEntrada(uuid.New(), 1, ontem.Add(2*time.Hour)))
	conferir(t, contar(id, ontem, "17"), http.StatusOK,
		fmt.Sprintf(`{"id":%q,"quantidade":"17","diferenca":"-23","saldo":"77","dias_restantes":null}`, id))
}

func TestFracaoDesconhecida(t *testing.T) {
	c := novoCenario(t)
	conferirErro(t, c.pedir(t, "contagens", corpoContagem(uuid.New(), ontem, `"fechadas":1,"fracao":"um_terco"`)),
		http.StatusUnprocessableEntity, "entrada_invalida", "fracao")
}

func TestEntradaInvalida(t *testing.T) {
	c := novoCenario(t)
	c.rendimento(t, "999999999")
	id, futuro := uuid.New(), time.Now().UTC().Add(6*time.Minute)
	casos := map[string]struct{ rota, corpo, campo string }{
		"embalagens zero":         {"entradas", corpoEntrada(id, 0, ontem), "embalagens"},
		"embalagens negativas":    {"entradas", corpoEntrada(id, -1, ontem), "embalagens"},
		"embalagens demais":       {"entradas", corpoEntrada(id, 1001, ontem), "embalagens"},
		"total não cabe":          {"entradas", corpoEntrada(id, 2, ontem), "embalagens"},
		"entrada sem id":          {"entradas", corpoEntrada(uuid.Nil, 1, ontem), "id"},
		"entrada futura":          {"entradas", corpoEntrada(id, 1, futuro), "ocorrido_em"},
		"entrada de 1970":         {"entradas", corpoEntrada(id, 1, time.Unix(0, 0)), "ocorrido_em"},
		"abertura de 1970":        {"aberturas", corpoAbertura(id, time.Unix(0, 0)), "aberta_em"},
		"entrada sem hora":        {"entradas", fmt.Sprintf(`{"id":%q,"embalagens":1}`, id), "ocorrido_em"},
		"chave desconhecida":      {"entradas", `{"quantidade":"3"}`, "quantidade"},
		"contagem sem id":         {"contagens", corpoContagem(uuid.Nil, ontem, `"quantidade":"1"`), "id"},
		"contagem futura":         {"contagens", corpoContagem(id, futuro, `"quantidade":"1"`), "ocorrido_em"},
		"contagem negativa":       {"contagens", corpoContagem(id, ontem, `"quantidade":"-1"`), "quantidade"},
		"contagem em número":      {"contagens", corpoContagem(id, ontem, `"quantidade":1`), "quantidade"},
		"contagem vazia":          {"contagens", fmt.Sprintf(`{"id":%q,"ocorrido_em":%q}`, id, ontem.Format(time.RFC3339)), "quantidade"},
		"unidade com fechadas":    {"contagens", corpoContagem(id, ontem, `"quantidade":"1","fechadas":1`), "fechadas"},
		"unidade com fração":      {"contagens", corpoContagem(id, ontem, `"quantidade":"1","fracao":"vazio"`), "fracao"},
		"fechadas sem fração":     {"contagens", corpoContagem(id, ontem, `"fechadas":1`), "fracao"},
		"fração sem fechadas":     {"contagens", corpoContagem(id, ontem, `"fracao":"vazio"`), "fechadas"},
		"fechadas negativas":      {"contagens", corpoContagem(id, ontem, `"fechadas":-1,"fracao":"cheio"`), "fechadas"},
		"fechadas demais":         {"contagens", corpoContagem(id, ontem, `"fechadas":1001,"fracao":"vazio"`), "fechadas"},
		"total contado não cabe":  {"contagens", corpoContagem(id, ontem, `"fechadas":1,"fracao":"cheio"`), "fechadas"},
		"abertura sem id":         {"aberturas", corpoAbertura(uuid.Nil, ontem), "id"},
		"abertura futura":         {"aberturas", corpoAbertura(id, futuro), "aberta_em"},
		"abertura sem hora":       {"aberturas", fmt.Sprintf(`{"id":%q}`, id), "aberta_em"},
		"abertura com vencimento": {"aberturas", `{"vence_em":"2026-12-22"}`, "vence_em"},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			conferirErro(t, c.pedir(t, caso.rota, caso.corpo), http.StatusUnprocessableEntity, "entrada_invalida", caso.campo)
		})
	}
	if n := c.contarLinhas(t, "movimentos_estoque") + c.contarLinhas(t, "embalagens_abertas"); n != 0 {
		t.Fatalf("a entrada inválida gravou %d linhas", n)
	}
}

// RF-02
func TestRemedioDeOutraFamilia(t *testing.T) {
	a := novoCenario(t)
	b := cenarioEm(t, a.pool)
	b.abrirReposicao(t)
	token := a.sessao(t, a.Responsavel)
	for rota, corpo := range map[string]string{
		"entradas":  corpoEntrada(uuid.New(), 1, ontem),
		"contagens": corpoContagem(uuid.New(), ontem, `"quantidade":"5"`),
		"aberturas": corpoAbertura(uuid.New(), ontem),
	} {
		for _, remedio := range []string{b.remedio.String(), uuid.NewString(), "nao-e-id"} {
			conferirErro(t, a.enviar(token, remedio, rota, corpo), http.StatusNotFound, "nao_encontrado", "")
		}
	}
	if n := a.contarLinhas(t, "movimentos_estoque") + a.contarLinhas(t, "embalagens_abertas"); n != 0 {
		t.Fatalf("a outra família ganhou %d linhas", n)
	}
	b.conferirReposicoes(t, "aberta")
}

// RF-38: 28 dias depois do dia local. Às 2h UTC ainda é o dia anterior em São Paulo.
func TestAbertura(t *testing.T) {
	c := novoCenario(t)
	c.executar(t, `UPDATE remedios SET validade_aberto_dias = 28 WHERE id = $1`, c.remedio)
	id := uuid.New()
	corpo := corpoAbertura(id, time.Date(2026, time.March, 3, 2, 0, 0, 0, time.UTC))
	esperado := fmt.Sprintf(`{"id":%q,"aberta_em":"2026-03-03T02:00:00Z","vence_em":"2026-03-30","encerrada_em":null,`+
		`"autor":{"id":%q,"nome":"Cuidadora Um"}}`, id, c.Cuidadoras[0])
	conferir(t, c.pedir(t, "aberturas", corpo), http.StatusCreated, esperado)
	// RF-07: a repetição devolve o gravado, mesmo com a validade alterada.
	c.executar(t, `UPDATE remedios SET validade_aberto_dias = 5 WHERE id = $1`, c.remedio)
	conferir(t, c.pedir(t, "aberturas", corpo), http.StatusOK, esperado)
}

// abrir devolve o id da embalagem aberta na hora pedida.
func (c cenario) abrir(t *testing.T, quando time.Time) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if w := c.pedir(t, "aberturas", corpoAbertura(id, quando)); w.Code != http.StatusCreated {
		t.Fatalf("resposta = %d %s", w.Code, w.Body)
	}
	return id
}

func (c cenario) conferirEncerrada(t *testing.T, id uuid.UUID, esperada *time.Time) {
	t.Helper()
	var obtida *time.Time
	if err := c.pool.QueryRow(t.Context(), `SELECT encerrada_em FROM embalagens_abertas WHERE id = $1`, id).Scan(&obtida); err != nil {
		t.Fatal(err)
	}
	if (obtida == nil) != (esperada == nil) || (obtida != nil && !obtida.Equal(*esperada)) {
		t.Fatalf("encerrada_em = %v, esperado %v", obtida, esperada)
	}
}

// RF-38
func TestAbrirOutra(t *testing.T) {
	c := novoCenario(t)
	outro := c
	outro.remedio = c.novoRemedio(t)
	doOutro := outro.abrir(t, ontem.Add(-time.Hour))

	primeira := c.abrir(t, ontem.Add(-time.Hour))
	c.conferirEncerrada(t, primeira, nil)
	segunda := c.abrir(t, ontem)
	c.conferirEncerrada(t, primeira, &ontem)
	c.conferirEncerrada(t, segunda, nil)
	c.conferirEncerrada(t, doOutro, nil)
}

// RF-38: a abertura que chega atrasada entra no lugar dela e não encerra a atual.
func TestAberturaAtrasada(t *testing.T) {
	c := novoCenario(t)
	meio := ontem.Add(-time.Hour)
	antiga, atual := c.abrir(t, ontem.Add(-2*time.Hour)), c.abrir(t, ontem)
	atrasada := c.abrir(t, meio)
	c.conferirEncerrada(t, antiga, &meio)
	c.conferirEncerrada(t, atrasada, &ontem)
	c.conferirEncerrada(t, atual, nil)
}

// RF-38
func TestAberturaSemValidade(t *testing.T) {
	c := novoCenario(t)
	id := uuid.New()
	conferir(t, c.pedir(t, "aberturas", corpoAbertura(id, ontem)), http.StatusCreated,
		fmt.Sprintf(`{"id":%q,"aberta_em":%q,"vence_em":null,"encerrada_em":null,"autor":{"id":%q,"nome":"Cuidadora Um"}}`,
			id, ontem.Format(time.RFC3339), c.Cuidadoras[0]))
}

func (c cenario) mover(t *testing.T, motivo, quantidade, ocorrido string, registro *uuid.UUID) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, gravado_em, autor_id)
		VALUES ($1, $2, $3, $4::text::numeric, $5, $6, $7::text::timestamptz, clock_timestamp(), $8)`,
		id, c.Paciente, c.remedio, quantidade, motivo, registro, ocorrido, c.Responsavel)
	return id
}

func (c cenario) movimentos(t *testing.T, remedio, consulta string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/pacientes/"+c.Paciente.String()+"/remedios/"+remedio+"/movimentos"+consulta, nil)
	r.Header.Set("Authorization", "Bearer "+c.sessao(t, c.Cuidadoras[0]))
	w := httptest.NewRecorder()
	c.api.ServeHTTP(w, r)
	return w
}

func lerPagina(t *testing.T, w *httptest.ResponseRecorder) (p paginaDeMovimentos) {
	t.Helper()
	if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil || w.Code != http.StatusOK {
		t.Fatalf("resposta = %d %s, erro %v", w.Code, w.Body, err)
	}
	return p
}

// O saldo de cada linha segue a RF-27: a contagem recomeça a conta, e o que tem a hora
// dela ou é anterior não muda o que vem depois.
func TestMovimentosComSaldo(t *testing.T) {
	c := novoCenario(t)
	c.mover(t, "entrada", "30", "2026-03-01T10:00:00Z", nil)
	c.mover(t, "contagem", "7", "2026-03-02T10:00:00Z", nil)
	c.mover(t, "entrada", "5", "2026-03-02T10:00:00Z", nil)
	c.mover(t, "entrada", "30", "2026-03-03T10:00:00Z", nil)
	// Gravada por último, com hora de antes da contagem.
	c.mover(t, "entrada", "2", "2026-03-01T12:00:00Z", nil)
	p := lerPagina(t, c.movimentos(t, c.remedio.String(), ""))
	var linhas []string
	for _, m := range p.Itens {
		linhas = append(linhas, fmt.Sprintf("%s %s=%s", m.Motivo, m.Quantidade, m.Saldo))
	}
	esperado := []string{"entrada 30=37", "contagem 7=7", "entrada 5=37", "entrada 2=32", "entrada 30=30"}
	if !slices.Equal(linhas, esperado) || p.ProximoCursor != nil {
		t.Fatalf("movimentos = %v, cursor %v\nesperado     %v", linhas, p.ProximoCursor, esperado)
	}
	if saldo, err := repository.New(c.pool).SaldoEstoque(t.Context(), repository.SaldoEstoqueParams{RemedioID: c.remedio}); err != nil || !saldo.Equal(p.Itens[0].Saldo) {
		t.Errorf("saldo da ficha = %s, da movimentação = %s, erro %v", saldo, p.Itens[0].Saldo, err)
	}
}

func TestMovimentosEmPaginas(t *testing.T) {
	c := novoCenario(t)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		SELECT gen_random_uuid(), $1, $2, 1, 'entrada', '2026-03-01'::timestamptz + n * interval '1 minute', $3
		FROM generate_series(1, 51) n`, c.Paciente, c.remedio, c.Responsavel)
	p := lerPagina(t, c.movimentos(t, c.remedio.String(), ""))
	if len(p.Itens) != 50 || p.ProximoCursor == nil || p.Itens[0].Saldo.String() != "51" {
		t.Fatalf("primeira página: %d itens, cursor %v", len(p.Itens), p.ProximoCursor)
	}
	u := lerPagina(t, c.movimentos(t, c.remedio.String(), "?cursor="+p.ProximoCursor.String()))
	if len(u.Itens) != 1 || u.ProximoCursor != nil || u.Itens[0].Saldo.String() != "1" {
		t.Fatalf("última página: %+v", u)
	}
	conferirErro(t, c.movimentos(t, c.remedio.String(), "?cursor=1"), http.StatusUnprocessableEntity, "entrada_invalida", "cursor")
}

func TestMovimentosDeOutraFamilia(t *testing.T) { // RF-02
	c := novoCenario(t)
	outra := cenarioEm(t, c.pool)
	conferirErro(t, c.movimentos(t, outra.remedio.String(), ""), http.StatusNotFound, "nao_encontrado", "")
}
