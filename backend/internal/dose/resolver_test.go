// O pacote é externo porque o teste usa `registro`. De dentro do pacote dose, um import
// de dose em registro viraria ciclo.
package dose_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	_ "time/tzdata"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/credencial"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/registro"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const remedioNome = "Losartana fictícia"

var (
	fuso = func() *time.Location {
		f, err := time.LoadLocation("America/Sao_Paulo")
		if err != nil {
			panic(err)
		}
		return f
	}()
	oitoHoras = time.Date(2026, 12, 22, 8, 0, 0, 0, fuso)
	agora     = time.Date(2026, 12, 22, 15, 0, 0, 0, fuso)

	proibido         = web.Falha(http.StatusForbidden, "papel_insuficiente", "")
	inexistente      = web.Falha(http.StatusNotFound, "nao_encontrado", "")
	resolvido        = web.Falha(http.StatusConflict, "conflito_resolvido", "")
	outroAberto      = web.Falha(http.StatusConflict, "conflito_aberto", "")
	jaAnulado        = web.Falha(http.StatusConflict, "registro_ja_anulado", "")
	respostaInvalida = web.Falha(http.StatusUnprocessableEntity, "entrada_invalida", "resposta")
)

// casa é uma família com um remédio oral de duas doses por dia, de 0,5, e saldo 100.
type casa struct {
	testebanco.FamiliaFicticia
	pool                *pgxpool.Pool
	remedio, prescricao uuid.UUID
}

func novaCasa(t *testing.T) casa {
	t.Helper()
	return casaEm(t, testebanco.Novo(t), 100)
}

func casaEm(t *testing.T, pool *pgxpool.Pool, saldo int) casa {
	t.Helper()
	c := casa{FamiliaFicticia: testebanco.Familia(t, pool), pool: pool, remedio: uuid.New()}
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, $3, 'comprimido', 'oral', 30, false, 10)`, c.remedio, c.Paciente, remedioNome)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, $4, 'entrada', '2026-01-01', $5)`, uuid.New(), c.Paciente, c.remedio, saldo, c.Responsavel)
	c.prescricao = c.prescrever(t, `'fixa', 0.5, '{08:00,20:00}', NULL, NULL, NULL`)
	return c
}

// prescrever recebe tipo, quantidade, horarios, referencia_dia, intervalo_minimo_min e maximo_dia.
func (c casa) prescrever(t *testing.T, valores string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, referencia_dia,
			intervalo_minimo_min, maximo_dia, inicio, orientacao, autor_id)
		VALUES ($1, $2, $3, $1, `+valores+`, '2026-01-01', 'Depois do café', $4)`,
		id, c.Paciente, c.remedio, c.Responsavel)
	return id
}

func (c casa) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

func ler[T any](t *testing.T, c casa, sql string, args ...any) (v T) {
	t.Helper()
	if err := c.pool.QueryRow(t.Context(), sql, args...).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func (c casa) responsavel() acesso.Membro {
	return acesso.Membro{Usuario: c.Responsavel, Paciente: c.Paciente, Papel: "responsavel", Fuso: fuso}
}

func (c casa) cuidadora(n int) acesso.Membro {
	return acesso.Membro{Usuario: c.Cuidadoras[n], Paciente: c.Paciente, Papel: "cuidadora", Fuso: fuso}
}

func (c casa) plantao(t *testing.T, n int, inicio time.Time) {
	t.Helper()
	c.executar(t, `INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, $3)`, c.Paciente, c.Cuidadoras[n], inicio)
}

func (c casa) envio(resultado string, minuto int) dose.Entrada {
	e := dose.Entrada{
		ID: uuid.New(), Prescricao: c.prescricao, PrevistaPara: &oitoHoras, OcorridoEm: oitoHoras.Add(time.Duration(minuto) * time.Minute),
		Resultado: resultado, Origem: dose.NaHora,
	}
	if resultado != dose.Dada {
		e.Motivo = "Estava com enjoo"
	}
	return e
}

func (c casa) enviar(t *testing.T, n int, e dose.Entrada) uuid.UUID {
	t.Helper()
	if _, err := dose.Registrar(t.Context(), c.pool, c.cuidadora(n), e, agora); err != nil {
		t.Fatal(err)
	}
	return e.ID
}

// relatar grava o relato da dose das 8h pela cuidadora n.
func (c casa) relatar(t *testing.T, n int, resultado string, minuto int) uuid.UUID {
	t.Helper()
	return c.enviar(t, n, c.envio(resultado, minuto))
}

// conflito grava duas doses dadas, das 8h05 e das 8h10, e devolve a segunda.
func (c casa) conflito(t *testing.T) uuid.UUID {
	t.Helper()
	c.relatar(t, 0, dose.Dada, 5)
	return c.relatar(t, 1, dose.Dada, 10)
}

func (c casa) resolver(t *testing.T, m acesso.Membro, id uuid.UUID, resposta string) {
	t.Helper()
	if err := dose.Resolver(t.Context(), c.pool, m, id, resposta, agora); err != nil {
		t.Fatal(err)
	}
}

// retrato resume o que o paciente tem gravado.
func (c casa) retrato(t *testing.T) string {
	t.Helper()
	return ler[string](t, c, `SELECT concat_ws(' | ',
		(SELECT string_agg(to_jsonb(r)::text, ',' ORDER BY id) FROM registros r WHERE paciente_id = $1),
		(SELECT string_agg(to_jsonb(m)::text, ',' ORDER BY id) FROM movimentos_estoque m WHERE paciente_id = $1),
		(SELECT string_agg(chave, ',' ORDER BY chave) FROM notificacoes WHERE paciente_id = $1),
		(SELECT count(*)::text FROM reposicoes WHERE paciente_id = $1))`, c.Paciente)
}

// recusar exige a falha e nenhuma gravação.
func (c casa) recusar(t *testing.T, m acesso.Membro, id uuid.UUID, resposta string, esperado error) {
	t.Helper()
	antes := c.retrato(t)
	if err := dose.Resolver(t.Context(), c.pool, m, id, resposta, agora); !reflect.DeepEqual(err, esperado) {
		t.Fatalf("%s: erro = %v, quer %v", resposta, err, esperado)
	}
	if c.retrato(t) != antes {
		t.Fatalf("%s: a falha gravou", resposta)
	}
}

func (c casa) exigirSaldo(t *testing.T, esperado string) {
	t.Helper()
	var saldo decimal.Decimal
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) (err error) {
		saldo, err = estoque.Saldo(t.Context(), tx, c.remedio)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if saldo.String() != esperado {
		t.Fatalf("saldo = %s, quer %s", saldo, esperado)
	}
}

// exigirBaixa confere que o relato baixou uma vez, com a hora dele.
func (c casa) exigirBaixa(t *testing.T, id uuid.UUID, quantidade string, ocorrido time.Time, autor uuid.UUID) {
	t.Helper()
	obtido := ler[string](t, c, `SELECT coalesce(string_agg(concat_ws(' ', motivo, quantidade, extract(epoch FROM ocorrido_em)::bigint, autor_id), ','), '')
		FROM movimentos_estoque WHERE registro_id = $1`, id)
	if esperado := fmt.Sprintf("dose -%s %d %s", quantidade, ocorrido.Unix(), autor); obtido != esperado {
		t.Fatalf("baixa = %q, quer %q", obtido, esperado)
	}
}

func (c casa) semBaixa(t *testing.T, id uuid.UUID) {
	t.Helper()
	if n := ler[int](t, c, `SELECT count(*) FROM movimentos_estoque WHERE registro_id = $1`, id); n != 0 {
		t.Fatalf("o relato moveu o estoque %d vezes", n)
	}
}

// exigirResolucao confere os três campos da resolução e se o relato foi anulado.
func (c casa) exigirResolucao(t *testing.T, id uuid.UUID, resolucao string, por uuid.UUID, motivo string) {
	t.Helper()
	obtido := ler[string](t, c, `SELECT concat_ws(' ', conflito_resolucao, conflito_resolvido_por, conflito_resolvido_em = $2,
		'/', anulado_por, anulado_em = $2, anulado_motivo) FROM registros WHERE id = $1`, id, agora)
	esperado := fmt.Sprintf("%s %s t /", resolucao, por)
	if motivo != "" {
		esperado += fmt.Sprintf(" %s t %s", por, motivo)
	}
	if obtido != esperado {
		t.Fatalf("relato = %q, quer %q", obtido, esperado)
	}
}

func (c casa) ocorrencias(t *testing.T) int {
	t.Helper()
	return ler[int](t, c, `SELECT count(*) FROM registros WHERE paciente_id = $1 AND tipo = 'ocorrencia'`, c.Paciente)
}

func (c casa) avisados(t *testing.T) []uuid.UUID {
	t.Helper()
	return ler[[]uuid.UUID](t, c, `SELECT coalesce(array_agg(destinatario_id), '{}') FROM notificacoes
		WHERE paciente_id = $1 AND tipo = 'ocorrencia_importante'`, c.Paciente)
}

// RF-20
func TestDoseAMais(t *testing.T) {
	c := novaCasa(t)
	c.plantao(t, 0, agora.Add(-time.Hour))
	id := c.conflito(t)
	c.semBaixa(t, id)
	c.exigirSaldo(t, "99.5")

	c.resolver(t, c.cuidadora(0), id, dose.DoseAMais)
	c.exigirSaldo(t, "99")
	c.exigirBaixa(t, id, "0.500", oitoHoras.Add(10*time.Minute), c.Cuidadoras[0])
	c.exigirResolucao(t, id, "dose_a_mais", c.Cuidadoras[0], "")

	var pagina registro.Pagina
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) (err error) {
		pagina, err = registro.Linha(t.Context(), tx, c.responsavel(), registro.Filtro{Dia: "2026-12-22", Tipo: "ocorrencia"})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(pagina.Itens) != 1 {
		t.Fatalf("ocorrências = %+v", pagina.Itens)
	}
	o := pagina.Itens[0]
	if !o.Importante || o.Autor != (registro.Pessoa{ID: c.Cuidadoras[0], Nome: "Cuidadora Um"}) || !o.OcorridoEm.Equal(oitoHoras.Add(10*time.Minute)) ||
		o.Texto != "Dose a mais: "+remedioNome+"." || o.Dose != nil {
		t.Errorf("ocorrência = %+v", o)
	}
	if err := registro.Validar(o.Tipo, o.Dados); err != nil {
		t.Errorf("dados fora do contrato: %s", o.Dados)
	}

	if quem := c.avisados(t); !slices.Equal(quem, []uuid.UUID{c.Responsavel}) {
		t.Errorf("avisados = %v, quer só o responsável", quem)
	}
	chave := ler[string](t, c, `SELECT chave FROM notificacoes WHERE tipo = 'ocorrencia_importante'`)
	if !strings.HasSuffix(chave, ":"+o.ID.String()) || strings.Contains(chave, remedioNome) {
		t.Errorf("chave do aviso = %q", chave)
	}
	if titulo, corpo, ok := push.TextoDe(push.TipoOcorrenciaImportante); !ok || strings.Contains(titulo+corpo, remedioNome) {
		t.Errorf("push = %q %q", titulo, corpo)
	}
}

// Quem resolve não recebe o próprio aviso, e o outro responsável recebe.
func TestAvisoAoOutroResponsavel(t *testing.T) {
	c := novaCasa(t)
	c.executar(t, `UPDATE membros SET papel = 'responsavel' WHERE usuario_id = $1`, c.Cuidadoras[2])
	c.resolver(t, c.responsavel(), c.conflito(t), dose.DoseAMais)
	if quem := c.avisados(t); !slices.Equal(quem, []uuid.UUID{c.Cuidadoras[2]}) {
		t.Errorf("avisados = %v, quer só o outro responsável", quem)
	}
}

// RF-20. O responsável resolve sem plantão.
func TestMesmaDose(t *testing.T) {
	c := novaCasa(t)
	id := c.conflito(t)
	c.resolver(t, c.responsavel(), id, dose.MesmaDose)
	c.exigirSaldo(t, "99.5")
	c.semBaixa(t, id)
	c.exigirResolucao(t, id, "mesma_dose", c.Responsavel, "Mesma dose")
	if n := ler[int](t, c, `SELECT count(*) FROM registros WHERE tipo = 'dose' AND anulado_em IS NULL AND conflito_com IS NULL`); n != 1 {
		t.Errorf("doses válidas = %d, quer a primeira", n)
	}
	if n, quem := c.ocorrencias(t), c.avisados(t); n != 0 || len(quem) != 0 {
		t.Errorf("ocorrências = %d, avisados = %v", n, quem)
	}
}

func TestSemPlantao(t *testing.T) {
	c := novaCasa(t)
	id := c.conflito(t)
	recusar := func(quando string) {
		t.Helper()
		t.Log(quando)
		c.recusar(t, c.cuidadora(0), id, dose.MesmaDose, proibido)
		c.recusar(t, c.cuidadora(0), id, dose.DoseAMais, proibido)
	}
	recusar("sem plantão aberto")
	c.plantao(t, 1, agora.Add(-time.Hour))
	recusar("com outra de plantão")
	c.executar(t, `UPDATE plantoes SET fim = $1`, agora)
	c.plantao(t, 0, agora.Add(-25*time.Hour))
	recusar("com o plantão vencido")
}

func TestDePlantao(t *testing.T) {
	c := novaCasa(t)
	c.plantao(t, 2, agora.Add(-time.Hour))
	id := c.conflito(t)
	c.resolver(t, c.cuidadora(2), id, dose.MesmaDose)
	c.exigirResolucao(t, id, "mesma_dose", c.Cuidadoras[2], "Mesma dose")
}

func TestJaResolvido(t *testing.T) {
	c := novaCasa(t)
	for _, primeira := range []string{dose.MesmaDose, dose.DoseAMais} {
		c := casaEm(t, c.pool, 100)
		id := c.conflito(t)
		c.resolver(t, c.responsavel(), id, primeira)
		c.recusar(t, c.responsavel(), id, dose.MesmaDose, resolvido)
		c.recusar(t, c.responsavel(), id, dose.DoseAMais, resolvido)
	}
}

// O relato anulado já encerrou o conflito, e a dose a mais não pode baixar.
func TestRelatoAnulado(t *testing.T) {
	c := novaCasa(t)
	id := c.conflito(t)
	if err := registro.Anular(t.Context(), c.pool, c.responsavel(), id, "Engano", agora); err != nil {
		t.Fatal(err)
	}
	c.recusar(t, c.responsavel(), id, dose.DoseAMais, resolvido)
	c.recusar(t, c.responsavel(), id, dose.MesmaDose, resolvido)
	c.exigirSaldo(t, "99.5")
}

// segurar trava o remédio como outra transação faria. A função devolvida solta.
func (c casa) segurar(t *testing.T) (pgx.Tx, func()) {
	t.Helper()
	tx, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	if _, err := tx.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	return tx, func() {
		if err := tx.Commit(t.Context()); err != nil {
			t.Error(err)
		}
	}
}

// emFila põe as ações na fila da trava do remédio, na ordem, e depois a solta.
func (c casa) emFila(t *testing.T, acoes ...func()) {
	t.Helper()
	tx, soltar := c.segurar(t)
	var espera sync.WaitGroup
	for i, acao := range acoes {
		espera.Go(acao)
		esperarParadas(t, tx, i+1)
	}
	soltar()
	espera.Wait()
}

func esperarParadas(t *testing.T, tx pgx.Tx, n int) {
	t.Helper()
	for range 500 {
		// Sem limpar, a transação não vê a conexão que chegou depois.
		if _, err := tx.Exec(t.Context(), `SELECT pg_stat_clear_snapshot()`); err != nil {
			t.Fatal(err)
		}
		var paradas int
		err := tx.QueryRow(t.Context(), `SELECT count(DISTINCT pid) FROM pg_locks l JOIN pg_stat_activity a USING (pid)
			WHERE a.datname = current_database() AND NOT l.granted`).Scan(&paradas)
		if err != nil {
			t.Fatal(err)
		}
		if paradas >= n {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("menos de %d conexões esperaram a trava", n)
}

func TestSimultaneo(t *testing.T) {
	pool := testebanco.Novo(t)
	casos := []struct {
		respostas [2]string
		saldo     string
	}{
		{[2]string{dose.DoseAMais, dose.DoseAMais}, "99"},
		{[2]string{dose.DoseAMais, dose.MesmaDose}, "99"},
		{[2]string{dose.MesmaDose, dose.DoseAMais}, "99.5"},
	}
	for _, caso := range casos {
		c := casaEm(t, pool, 100)
		c.plantao(t, 0, agora.Add(-time.Hour))
		id := c.conflito(t)
		var erros [2]error
		c.emFila(t,
			func() { erros[0] = dose.Resolver(t.Context(), c.pool, c.responsavel(), id, caso.respostas[0], agora) },
			func() { erros[1] = dose.Resolver(t.Context(), c.pool, c.cuidadora(0), id, caso.respostas[1], agora) },
		)
		if erros[0] != nil || !reflect.DeepEqual(erros[1], resolvido) {
			t.Errorf("%v: erros = %v", caso.respostas, erros)
		}
		c.exigirSaldo(t, caso.saldo)
	}
}

// A outra pessoa anula o mesmo relato. Em toda ordem, sobra uma dose baixada.
func TestAnularEnquantoResolve(t *testing.T) {
	pool := testebanco.Novo(t)
	casos := []struct {
		resposta                 string
		anulaAntes               bool
		erroResolver, erroAnular error
		ocorrencias              int
	}{
		{dose.DoseAMais, true, resolvido, nil, 0},
		{dose.MesmaDose, true, resolvido, nil, 0},
		// A dose a mais baixa, e a anulação devolve.
		{dose.DoseAMais, false, nil, nil, 1},
		{dose.MesmaDose, false, nil, jaAnulado, 0},
	}
	for _, caso := range casos {
		c := casaEm(t, pool, 100)
		id := c.conflito(t)
		var erroResolver, erroAnular error
		acoes := []func(){
			func() { erroResolver = dose.Resolver(t.Context(), c.pool, c.responsavel(), id, caso.resposta, agora) },
			func() { erroAnular = registro.Anular(t.Context(), c.pool, c.cuidadora(1), id, "Engano", agora) },
		}
		if caso.anulaAntes {
			slices.Reverse(acoes)
		}
		c.emFila(t, acoes...)
		if !reflect.DeepEqual(erroResolver, caso.erroResolver) || !reflect.DeepEqual(erroAnular, caso.erroAnular) {
			t.Errorf("%+v: resolver = %v, anular = %v", caso, erroResolver, erroAnular)
		}
		c.exigirSaldo(t, "99.5")
		if n := c.ocorrencias(t); n != caso.ocorrencias {
			t.Errorf("%+v: ocorrências = %d", caso, n)
		}
	}
}

// O plantão termina enquanto a resposta espera a trava.
func TestPlantaoTerminaNaEspera(t *testing.T) {
	c := novaCasa(t)
	c.plantao(t, 0, agora.Add(-time.Hour))
	id := c.conflito(t)
	tx, soltar := c.segurar(t)
	var erro error
	var espera sync.WaitGroup
	espera.Go(func() { erro = dose.Resolver(t.Context(), c.pool, c.cuidadora(0), id, dose.DoseAMais, agora) })
	esperarParadas(t, tx, 1)
	c.executar(t, `UPDATE plantoes SET fim = $1`, agora)
	soltar()
	espera.Wait()
	if !reflect.DeepEqual(erro, proibido) {
		t.Errorf("erro = %v, quer %v", erro, proibido)
	}
	c.exigirSaldo(t, "99.5")
}

func TestRecusaAceitaSoMesma(t *testing.T) {
	c := novaCasa(t)
	c.relatar(t, 0, dose.Dada, 5)
	recusa := c.relatar(t, 1, dose.Recusada, 10)
	c.recusar(t, c.responsavel(), recusa, dose.DoseAMais, respostaInvalida)
	c.resolver(t, c.responsavel(), recusa, dose.MesmaDose)
	c.exigirResolucao(t, recusa, "mesma_dose", c.Responsavel, "Mesma dose")
	c.exigirSaldo(t, "99.5")
}

// RF-02
func TestOutroPaciente(t *testing.T) {
	c := novaCasa(t)
	outra := casaEm(t, c.pool, 100)
	id := c.conflito(t)
	c.recusar(t, outra.responsavel(), id, dose.DoseAMais, inexistente)
	c.recusar(t, outra.responsavel(), id, dose.MesmaDose, inexistente)
	c.recusar(t, c.responsavel(), uuid.New(), dose.MesmaDose, inexistente)
}

func TestSemConflito(t *testing.T) {
	c := novaCasa(t)
	valida := c.relatar(t, 0, dose.Dada, 5)
	diario := uuid.New()
	_, _, err := registro.Registrar(t.Context(), c.pool, c.cuidadora(0), registro.Entrada{
		ID: diario, Tipo: "diario", OcorridoEm: oitoHoras, Dados: json.RawMessage(`{"como_passou":"bem"}`),
	}, agora)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []uuid.UUID{valida, diario} {
		c.recusar(t, c.responsavel(), id, dose.MesmaDose, inexistente)
		c.recusar(t, c.responsavel(), id, dose.DoseAMais, inexistente)
	}
}

func TestRespostaDesconhecida(t *testing.T) {
	c := novaCasa(t)
	id := c.conflito(t)
	for _, resposta := range []string{"", "dose_anulada", "MESMA_DOSE"} {
		c.recusar(t, c.responsavel(), id, resposta, respostaInvalida)
	}
}

// RF-36: a baixa é a quantidade do segundo relato, e não a do primeiro.
func TestDoseAMaisVariavel(t *testing.T) {
	c := novaCasa(t)
	c.prescricao = c.prescrever(t, `'variavel', NULL, '{08:00}', 20, NULL, NULL`)
	primeira, segunda := c.envio(dose.Dada, 5), c.envio(dose.Dada, 10)
	doze, dezoito := decimal.NewFromInt(12), decimal.RequireFromString("18.25")
	primeira.Quantidade, segunda.Quantidade = &doze, &dezoito
	c.enviar(t, 0, primeira)
	c.enviar(t, 1, segunda)
	c.exigirSaldo(t, "88")
	c.resolver(t, c.responsavel(), segunda.ID, dose.DoseAMais)
	c.exigirSaldo(t, "69.75")
	c.exigirBaixa(t, segunda.ID, "18.250", segunda.OcorridoEm, c.Responsavel)
}

// O servidor não abre conflito em dose só se necessário, mas o banco aceita. O relato
// entra pelo banco, com quantidade diferente da prescrição.
func TestDoseAMaisSeNecessario(t *testing.T) {
	c := novaCasa(t)
	c.prescricao = c.prescrever(t, `'se_necessario', 2, '{}', NULL, 360, 4`)
	primeira := c.envio(dose.Dada, 5)
	primeira.PrevistaPara = nil
	c.enviar(t, 0, primeira)
	id, ocorrido := uuid.New(), oitoHoras.Add(10*time.Minute)
	c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia, remedio_id, prescricao_id, resultado, quantidade, conflito_com)
		VALUES ($1, $2, 'dose', $3, $4, '2026-12-22', $5, $6, 'dada', 3, $7)`,
		id, c.Paciente, c.Cuidadoras[1], ocorrido, c.remedio, c.prescricao, primeira.ID)
	c.exigirSaldo(t, "98")
	c.resolver(t, c.responsavel(), id, dose.DoseAMais)
	c.exigirSaldo(t, "95")
	c.exigirBaixa(t, id, "3.000", ocorrido, c.Responsavel)
}

// RF-09: com 12, a primeira dose deixa 11 dias, e a dose a mais deixa 10.
func TestDoseAMaisAbreReposicao(t *testing.T) {
	c := casaEm(t, testebanco.Novo(t), 12)
	id := c.conflito(t)
	abertas := func() int {
		return ler[int](t, c, `SELECT count(*) FROM reposicoes WHERE remedio_id = $1 AND situacao = 'aberta'`, c.remedio)
	}
	if n := abertas(); n != 0 {
		t.Fatalf("antes da resposta, reposições = %d", n)
	}
	c.resolver(t, c.responsavel(), id, dose.DoseAMais)
	if n := abertas(); n != 1 {
		t.Fatalf("depois da resposta, reposições = %d", n)
	}
}

// Uma dose dada em conflito com o próprio segundo relato: anular este a deixaria valendo
// sem baixa. Ela precisa de resposta antes.
func TestConflitoEmCadeia(t *testing.T) {
	c := novaCasa(t)
	primeira := c.relatar(t, 0, dose.Dada, 5)
	aMais := c.relatar(t, 1, dose.Dada, 10)
	c.resolver(t, c.responsavel(), aMais, dose.DoseAMais)
	if err := registro.Anular(t.Context(), c.pool, c.responsavel(), primeira, "Engano", agora); err != nil {
		t.Fatal(err)
	}
	segunda := c.relatar(t, 0, dose.Dada, 2)
	terceira := c.relatar(t, 2, dose.Dada, 30)
	if com := ler[uuid.UUID](t, c, `SELECT conflito_com FROM registros WHERE id = $1`, terceira); com != segunda {
		t.Fatalf("o cenário mudou: a terceira está em conflito com %s, e não com a segunda", com)
	}
	c.recusar(t, c.responsavel(), segunda, dose.MesmaDose, outroAberto)
	c.resolver(t, c.responsavel(), terceira, dose.MesmaDose)
	c.resolver(t, c.responsavel(), segunda, dose.MesmaDose)
	c.exigirSaldo(t, "99.5")
}

// A recusa em conflito com o segundo relato volta a valer quando ele sai.
func TestRecusaPresaAoSegundo(t *testing.T) {
	c := novaCasa(t)
	recusa := c.relatar(t, 0, dose.Recusada, 5)
	c.relatar(t, 1, dose.Dada, 10)
	segunda := c.relatar(t, 2, dose.Dada, 0)
	if com := ler[uuid.UUID](t, c, `SELECT conflito_com FROM registros WHERE id = $1`, recusa); com != segunda {
		t.Fatalf("o cenário mudou: a recusa está em conflito com %s", com)
	}
	c.resolver(t, c.responsavel(), segunda, dose.MesmaDose)
	c.exigirResolucao(t, segunda, "mesma_dose", c.Responsavel, "Mesma dose")
	c.exigirResolucao(t, recusa, "dose_anulada", c.Responsavel, "")
	c.exigirSaldo(t, "99.5")
}

// A baixa, a resolução, a ocorrência e o aviso entram juntos, ou nenhum entra.
func TestFalhaNoAvisoDesfaz(t *testing.T) {
	c := novaCasa(t)
	c.plantao(t, 0, agora.Add(-time.Hour))
	id := c.conflito(t)
	c.executar(t, `CREATE FUNCTION falhar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha forçada'; END $$`)
	c.executar(t, `CREATE TRIGGER falha_forcada BEFORE INSERT ON notificacoes FOR EACH ROW EXECUTE FUNCTION falhar()`)
	antes := c.retrato(t)
	err := dose.Resolver(t.Context(), c.pool, c.cuidadora(0), id, dose.DoseAMais, agora)
	if err == nil || strings.Contains(err.Error(), remedioNome) {
		t.Fatalf("erro = %v", err)
	}
	if c.retrato(t) != antes {
		t.Error("a falha no aviso deixou dado gravado")
	}
}

// As rotas usam o relógio de verdade. As doses ficam em ontem, que é sempre passado.

type objeto = map[string]any

type visita struct {
	casa
	saida *bytes.Buffer
	api   http.Handler
	ontem time.Time // meia-noite de ontem em São Paulo
}

func novaVisita(t *testing.T) visita {
	t.Helper()
	ano, mes, dia := time.Now().In(fuso).Date()
	v := visita{casa: novaCasa(t), saida: &bytes.Buffer{}, ontem: time.Date(ano, mes, dia-1, 0, 0, 0, 0, fuso)}
	servico := conta.Novo(v.pool, config.Config{URLPublica: "https://lilica.example"})
	mux := http.NewServeMux()
	for _, rota := range dose.Rotas(v.pool) {
		mux.Handle(rota.Metodo+" "+rota.Padrao, servico.Autenticar(acesso.Proteger(v.pool, rota)))
	}
	v.api = web.Registrar(slog.New(slog.NewTextHandler(v.saida, &slog.HandlerOptions{Level: slog.LevelDebug})), mux)
	return v
}

func (v visita) as(hora, minuto int) time.Time {
	return time.Date(v.ontem.Year(), v.ontem.Month(), v.ontem.Day(), hora, minuto, 0, 0, fuso)
}

func texto(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func (v visita) chamar(t *testing.T, usuario uuid.UUID, metodo, sufixo string, corpo any) *httptest.ResponseRecorder {
	t.Helper()
	bruto, ok := corpo.(string)
	if !ok {
		b, err := json.Marshal(corpo)
		if err != nil {
			t.Fatal(err)
		}
		bruto = string(b)
	}
	token := uuid.NewString()
	v.executar(t, `INSERT INTO sessoes (usuario_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '1 day')`,
		usuario, credencial.HashDoToken(token))
	r := httptest.NewRequest(metodo, "/api/pacientes/"+v.Paciente.String()+"/doses"+sufixo, strings.NewReader(bruto))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	v.api.ServeHTTP(w, r)
	return w
}

func lerCorpo(t *testing.T, w *httptest.ResponseRecorder, status int) (corpo objeto) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d %s, quer %d", w.Code, w.Body, status)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	return corpo
}

func exigirErro(t *testing.T, w *httptest.ResponseRecorder, status int, codigo, detalhe string) {
	t.Helper()
	corpo := lerCorpo(t, w, status)
	if corpo["codigo"] != codigo || corpo["detalhe"] != detalhe || corpo["mensagem"] == "" || len(corpo) != 3 {
		t.Fatalf("erro = %v, quer %s com detalhe %q", corpo, codigo, detalhe)
	}
}

// semHora tira a hora que só o servidor sabe, e exige que ela venha em UTC.
func semHora(t *testing.T, o any, nome string) {
	t.Helper()
	m, _ := o.(objeto)
	if hora, _ := m[nome].(string); !strings.HasSuffix(hora, "Z") {
		t.Errorf("%s = %v, quer instante em UTC", nome, m[nome])
	}
	delete(m, nome)
}

func exigirIgual(t *testing.T, obtido, esperado any) {
	t.Helper()
	if !reflect.DeepEqual(obtido, esperado) {
		t.Fatalf("obtido = %v\nquer   = %v", obtido, esperado)
	}
}

func pessoaJSON(id uuid.UUID, nome string) objeto { return objeto{"id": id.String(), "nome": nome} }

// corpo é o envio da dose das 8h de ontem.
func (v visita) corpo(resultado string, minuto int) objeto {
	o := objeto{
		"id": uuid.NewString(), "prescricao_id": v.prescricao.String(), "prevista_para": texto(v.as(8, 0)),
		"ocorrido_em": texto(v.as(8, minuto)), "resultado": resultado, "origem": "na_hora", "confirmacoes": []string{},
	}
	if resultado != dose.Dada {
		o["motivo"] = "Estava com enjoo"
	}
	return o
}

// com copia o objeto e troca campos. Valor nil tira a chave.
func com(o objeto, pares ...any) objeto {
	saida := objeto{}
	for k, v := range o {
		saida[k] = v
	}
	for i := 0; i < len(pares); i += 2 {
		if pares[i+1] == nil {
			delete(saida, pares[i].(string))
			continue
		}
		saida[pares[i].(string)] = pares[i+1]
	}
	return saida
}

// registroJSON é o esquema `Registro` do envio, sem gravado_em.
func (v visita) registroJSON(envio, autor objeto) objeto {
	d := objeto{
		"prescricao_id": envio["prescricao_id"], "remedio_id": v.remedio.String(), "remedio_nome": remedioNome, "unidade": "comprimido",
		"prevista_para": envio["prevista_para"], "resultado": envio["resultado"], "quantidade": "0.5", "motivo": "", "local_aplicacao": envio["local_aplicacao"],
	}
	if envio["resultado"] != dose.Dada {
		d["quantidade"], d["motivo"] = nil, envio["motivo"]
	}
	nota, _ := envio["texto"].(string)
	return objeto{
		"id": envio["id"], "tipo": "dose", "autor": autor, "ocorrido_em": envio["ocorrido_em"], "dia": v.ontem.Format(time.DateOnly),
		"dados": nil, "dose": d, "texto": nota, "importante": false, "divergente": false,
		"fora_do_limite": false, "conflito": nil, "anulacao": nil,
	}
}

func aberto(comID any) objeto {
	return objeto{"com": comID, "resolucao": nil, "resolvido_por": nil, "resolvido_em": nil}
}

func TestRotas(t *testing.T) {
	obtidas := []string{}
	for _, r := range dose.Rotas(nil) {
		obtidas = append(obtidas, r.Metodo+" "+r.Padrao)
		if r.Publica || !slices.Equal(r.Papeis, []string{"responsavel", "cuidadora"}) {
			t.Errorf("%s: papéis = %v, pública = %v", r.Padrao, r.Papeis, r.Publica)
		}
	}
	exigirIgual(t, obtidas, []string{
		"GET /api/pacientes/{paciente}/doses",
		"POST /api/pacientes/{paciente}/doses",
		"POST /api/pacientes/{paciente}/doses/{registro}/resolver",
	})
}

func TestHTTPRegistrar(t *testing.T) {
	v := novaVisita(t)
	um, dois := pessoaJSON(v.Cuidadoras[0], "Cuidadora Um"), pessoaJSON(v.Cuidadoras[1], "Cuidadora Dois")

	primeira := com(v.corpo(dose.Dada, 5), "texto", "Tomou com água", "local_aplicacao", "Braço")
	for _, status := range []int{http.StatusCreated, http.StatusOK} { // RF-07
		corpo := lerCorpo(t, v.chamar(t, v.Cuidadoras[0], "POST", "", primeira), status)
		semHora(t, corpo, "gravado_em")
		exigirIgual(t, corpo, v.registroJSON(primeira, um))
	}
	v.exigirSaldo(t, "99.5")

	segunda := v.corpo(dose.Dada, 10) // RF-05
	corpo := lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "POST", "", segunda), http.StatusCreated)
	semHora(t, corpo, "gravado_em")
	exigirIgual(t, corpo, com(v.registroJSON(segunda, dois), "conflito", aberto(primeira["id"])))
	v.exigirSaldo(t, "99.5")

	recusa := com(v.corpo(dose.Recusada, 0), "prevista_para", texto(v.as(20, 0)), "ocorrido_em", texto(v.as(20, 5)))
	corpo = lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "POST", "", recusa), http.StatusCreated)
	semHora(t, corpo, "gravado_em")
	exigirIgual(t, corpo, v.registroJSON(recusa, dois))

	exigirErro(t, v.chamar(t, v.Cuidadoras[1], "POST", "", primeira), 409, "id_em_uso", "")
	v.semVazar(t)
}

// RF-36
func TestHTTPQuantidade(t *testing.T) {
	v := novaVisita(t)
	v.prescricao = v.prescrever(t, `'variavel', NULL, '{08:00}', 20, NULL, NULL`)
	envio := v.corpo(dose.Dada, 5)
	exigirErro(t, v.chamar(t, v.Responsavel, "POST", "", envio), 422, "entrada_invalida", "quantidade")
	exigirErro(t, v.chamar(t, v.Responsavel, "POST", "", com(envio, "quantidade", 18)), 422, "entrada_invalida", "quantidade")
	corpo := lerCorpo(t, v.chamar(t, v.Responsavel, "POST", "", com(envio, "quantidade", "18.25")), http.StatusCreated)
	if q := corpo["dose"].(objeto)["quantidade"]; q != "18.25" {
		t.Errorf("quantidade = %v", q)
	}
	v.exigirSaldo(t, "81.75")
}

func TestHTTPCorpoInvalido(t *testing.T) {
	v := novaVisita(t)
	bom := v.corpo(dose.Dada, 5)
	antes := v.retrato(t)
	casos := []struct {
		corpo any
		campo string
	}{
		{"", "corpo"},
		{"[]", "corpo"},
		{com(bom, "sugestao", "1"), "sugestao"},
		{com(bom, "id", nil), "id"},
		{com(bom, "id", "abc"), "id"},
		{com(bom, "prescricao_id", nil), "prescricao_id"},
		{com(bom, "prevista_para", nil), "prevista_para"},
		{com(bom, "prevista_para", "ontem"), "prevista_para"},
		{com(bom, "ocorrido_em", nil), "ocorrido_em"},
		{com(bom, "resultado", nil), "resultado"},
		{com(bom, "resultado", "talvez"), "resultado"},
		{com(bom, "resultado", dose.Recusada), "motivo"},
		{com(bom, "origem", nil), "origem"},
		{com(bom, "confirmacoes", nil), "confirmacoes"},
		{com(bom, "confirmacoes", json.RawMessage("null")), "confirmacoes"},
		{com(bom, "confirmacoes", []string{"sim"}), "confirmacoes"},
		{com(bom, "texto", strings.Repeat("a", 2001)), "texto"},
		{com(bom, "local_aplicacao", strings.Repeat("a", 101)), "local_aplicacao"},
	}
	for _, caso := range casos {
		t.Log(caso.campo)
		exigirErro(t, v.chamar(t, v.Responsavel, "POST", "", caso.corpo), 422, "entrada_invalida", caso.campo)
	}
	exigirErro(t, v.chamar(t, v.Responsavel, "POST", "", com(bom, "prescricao_id", uuid.NewString())), 404, "nao_encontrado", "")
	if v.retrato(t) != antes {
		t.Error("o corpo inválido gravou")
	}
}

// RF-22 e RF-31
func TestHTTPForaDoLimite(t *testing.T) {
	v := novaVisita(t)
	v.prescricao = v.prescrever(t, `'se_necessario', 2, '{}', NULL, 360, 4`)
	lerCorpo(t, v.chamar(t, v.Cuidadoras[0], "POST", "", com(v.corpo(dose.Dada, 5), "prevista_para", nil)), http.StatusCreated)

	envio := com(v.corpo(dose.Dada, 30), "prevista_para", nil)
	detalhe := "Última dose em " + v.ontem.Format("02/01") + " às 8h05, por Cuidadora Um."
	exigirErro(t, v.chamar(t, v.Cuidadoras[1], "POST", "", envio), 409, "fora_do_limite", detalhe)
	v.exigirSaldo(t, "98")
	corpo := lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "POST", "", com(envio, "confirmacoes", []string{"fora_do_limite"})), http.StatusCreated)
	if corpo["fora_do_limite"] != true || corpo["dose"].(objeto)["prevista_para"] != nil {
		t.Errorf("registro = %v", corpo)
	}
	fila := com(v.corpo(dose.Dada, 40), "prevista_para", nil, "origem", "fila")
	if corpo := lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "POST", "", fila), http.StatusCreated); corpo["fora_do_limite"] != true {
		t.Errorf("registro da fila = %v", corpo)
	}
	v.exigirSaldo(t, "94")
	v.semVazar(t)
}

// RF-32: a antiga dada às 8h chega pela fila depois da troca das 9h.
func TestHTTPConferirAntes(t *testing.T) {
	v := novaVisita(t)
	antiga := v.corpo(dose.Dada, 5)
	v.prescricao = v.prescrever(t, `'fixa', 0.5, '{20:00}', NULL, NULL, NULL`)
	v.executar(t, `UPDATE prescricoes SET encerrada_em = $2, substituida_por = $3 WHERE id = $1`, antiga["prescricao_id"], v.as(9, 0), v.prescricao)
	exigirErro(t, v.chamar(t, v.Cuidadoras[0], "POST", "", antiga), 422, "entrada_invalida", "prescricao_id")
	lerCorpo(t, v.chamar(t, v.Cuidadoras[0], "POST", "", com(antiga, "origem", "fila")), http.StatusCreated)

	nova := com(v.corpo(dose.Dada, 0), "prevista_para", texto(v.as(20, 0)), "ocorrido_em", texto(v.as(20, 5)))
	exigirErro(t, v.chamar(t, v.Cuidadoras[1], "POST", "", nova), 409, "conferir_antes", "")
	v.exigirSaldo(t, "99.5")
	dia := lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "GET", "?dia="+v.ontem.Format(time.DateOnly), ""), http.StatusOK)
	if d := dia["doses"].([]any)[1].(objeto); d["situacao"] != "conferir_antes" {
		t.Errorf("situação = %v", d["situacao"])
	}
	lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "POST", "", com(nova, "confirmacoes", []string{"conferir_antes"})), http.StatusCreated)
	v.exigirSaldo(t, "99")
}

func TestHTTPResolver(t *testing.T) {
	v := novaVisita(t)
	dois, responsavel := pessoaJSON(v.Cuidadoras[1], "Cuidadora Dois"), pessoaJSON(v.Responsavel, "Responsável Fictício")
	conflito := func(hora int, sufixo string) (primeira, segunda objeto) {
		t.Helper()
		troca := func(minuto int) objeto {
			return com(v.corpo(dose.Dada, 0), "prevista_para", texto(v.as(hora, 0)), "ocorrido_em", texto(v.as(hora, minuto)), "texto", sufixo)
		}
		primeira, segunda = troca(5), troca(10)
		lerCorpo(t, v.chamar(t, v.Cuidadoras[0], "POST", "", primeira), http.StatusCreated)
		lerCorpo(t, v.chamar(t, v.Cuidadoras[1], "POST", "", segunda), http.StatusCreated)
		return primeira, segunda
	}
	resolver := func(usuario uuid.UUID, id any, corpo any) *httptest.ResponseRecorder {
		t.Helper()
		return v.chamar(t, usuario, "POST", fmt.Sprintf("/%s/resolver", id), corpo)
	}
	primeira, segunda := conflito(8, "Relato da manhã")
	id := segunda["id"]

	for _, caso := range []struct{ corpo, campo string }{
		{``, "corpo"}, {`{}`, "resposta"}, {`{"resposta":null}`, "resposta"}, {`{"resposta":"dose_anulada"}`, "resposta"}, {`{"resposta":1}`, "resposta"},
		{`{"resposta":"mesma_dose","motivo":"x"}`, "motivo"},
	} {
		exigirErro(t, resolver(v.Responsavel, id, caso.corpo), 422, "entrada_invalida", caso.campo)
	}
	mesma, aMais := objeto{"resposta": "mesma_dose"}, objeto{"resposta": "dose_a_mais"}
	exigirErro(t, resolver(v.Cuidadoras[0], id, mesma), 403, "papel_insuficiente", "")
	exigirErro(t, resolver(v.Responsavel, "abc", mesma), 404, "nao_encontrado", "")
	exigirErro(t, resolver(v.Responsavel, primeira["id"], mesma), 404, "nao_encontrado", "")

	corpo := lerCorpo(t, resolver(v.Responsavel, id, mesma), http.StatusOK)
	semHora(t, corpo, "gravado_em")
	semHora(t, corpo["conflito"], "resolvido_em")
	semHora(t, corpo["anulacao"], "anulado_em")
	exigirIgual(t, corpo, com(v.registroJSON(segunda, dois),
		"conflito", objeto{"com": primeira["id"], "resolucao": "mesma_dose", "resolvido_por": responsavel},
		"anulacao", objeto{"autor": responsavel, "motivo": "Mesma dose"}))
	exigirErro(t, resolver(v.Responsavel, id, aMais), 409, "conflito_resolvido", "")

	primeira, segunda = conflito(20, "Relato da noite")
	v.plantao(t, 0, time.Now().Add(-time.Hour))
	corpo = lerCorpo(t, resolver(v.Cuidadoras[0], segunda["id"], aMais), http.StatusOK)
	semHora(t, corpo, "gravado_em")
	semHora(t, corpo["conflito"], "resolvido_em")
	exigirIgual(t, corpo, com(v.registroJSON(segunda, dois), "conflito",
		objeto{"com": primeira["id"], "resolucao": "dose_a_mais", "resolvido_por": pessoaJSON(v.Cuidadoras[0], "Cuidadora Um")}))
	v.exigirSaldo(t, "98.5")
	v.semVazar(t)
}

func TestHTTPDoDia(t *testing.T) {
	v := novaVisita(t)
	um := pessoaJSON(v.Cuidadoras[0], "Cuidadora Um")
	avulsa := v.prescrever(t, `'se_necessario', 2, '{}', NULL, 360, 4`)
	consulta := "?dia=" + v.ontem.Format(time.DateOnly)
	seNecessario := objeto{
		"prescricao_id": avulsa.String(), "remedio_id": v.remedio.String(), "remedio_nome": remedioNome, "unidade": "comprimido", "via": "oral",
		"quantidade": "2", "orientacao": "Depois do café", "intervalo_minimo_min": 360.0, "maximo_dia": 4.0, "ultimo_local": nil, "ultima_dose": nil,
	}
	comHorario := func(hora int, situacao string, local any, registros ...any) objeto {
		return objeto{
			"prescricao_id": v.prescricao.String(), "remedio_id": v.remedio.String(), "remedio_nome": remedioNome, "unidade": "comprimido", "via": "oral",
			"tipo": "fixa", "quantidade": "0.5", "orientacao": "Depois do café", "prevista_para": texto(v.as(hora, 0)), "situacao": situacao,
			"conferir_por": nil, "ultimo_local": local, "registros": append([]any{}, registros...),
		}
	}
	dia := func(doses ...any) objeto {
		return objeto{"dia": v.ontem.Format(time.DateOnly), "doses": doses, "se_necessario": []any{seNecessario}}
	}
	exigirIgual(t, lerCorpo(t, v.chamar(t, v.Cuidadoras[2], "GET", consulta, ""), 200),
		dia(comHorario(8, "atrasada", nil), comHorario(20, "atrasada", nil)))

	primeira, segunda := com(v.corpo(dose.Dada, 5), "local_aplicacao", "Braço"), v.corpo(dose.Dada, 10)
	for _, envio := range []objeto{primeira, segunda} {
		lerCorpo(t, v.chamar(t, v.Cuidadoras[0], "POST", "", envio), http.StatusCreated)
	}
	lerCorpo(t, v.chamar(t, v.Responsavel, "POST", "/"+segunda["id"].(string)+"/resolver", objeto{"resposta": "mesma_dose"}), http.StatusOK)

	local := objeto{"local_aplicacao": "Braço", "ocorrido_em": texto(v.as(8, 5))}
	seNecessario["ultimo_local"] = local
	seNecessario["ultima_dose"] = objeto{"registro_id": primeira["id"], "autor": um, "ocorrido_em": texto(v.as(8, 5))}
	corpo := lerCorpo(t, v.chamar(t, v.Cuidadoras[2], "GET", consulta, ""), 200)
	relatos, _ := corpo["doses"].([]any)[0].(objeto)["registros"].([]any)
	if len(relatos) != 2 {
		t.Fatalf("relatos = %v", relatos)
	}
	semHora(t, relatos[0], "gravado_em")
	semHora(t, relatos[1], "gravado_em")
	semHora(t, relatos[1].(objeto)["conflito"], "resolvido_em")
	semHora(t, relatos[1].(objeto)["anulacao"], "anulado_em")
	responsavel := pessoaJSON(v.Responsavel, "Responsável Fictício")
	anulada := com(v.registroJSON(segunda, um),
		"conflito", objeto{"com": primeira["id"], "resolucao": "mesma_dose", "resolvido_por": responsavel},
		"anulacao", objeto{"autor": responsavel, "motivo": "Mesma dose"})
	exigirIgual(t, corpo, dia(comHorario(8, "dada", local, v.registroJSON(primeira, um), anulada), comHorario(20, "atrasada", local)))

	vazio := lerCorpo(t, v.chamar(t, v.Responsavel, "GET", "?dia=2025-12-31", ""), 200)
	exigirIgual(t, vazio, objeto{"dia": "2025-12-31", "doses": []any{}, "se_necessario": []any{}})

	antes := time.Now().In(fuso).Format(time.DateOnly)
	hoje := lerCorpo(t, v.chamar(t, v.Responsavel, "GET", "", ""), 200)["dia"]
	if depois := time.Now().In(fuso).Format(time.DateOnly); hoje != antes && hoje != depois {
		t.Errorf("sem parâmetro, dia = %v, quer %s", hoje, antes)
	}

	for consulta, campo := range map[string]string{
		"?dia=": "dia", "?dia=22/12/2026": "dia", "?dia=2026-02-30": "dia", "?dia=2026-12-22&dia=2026-12-21": "dia",
		"?dia=9999-12-31": "dia", "?dia=0000-01-01": "dia", "?data=2026-12-22": "data", "?dia=%zz": "consulta",
	} {
		exigirErro(t, v.chamar(t, v.Responsavel, "GET", consulta, ""), 422, "entrada_invalida", campo)
	}
	v.semVazar(t)
}

// RF-02, com a mesma resposta em toda rota.
func TestHTTPSemVinculo(t *testing.T) {
	v := novaVisita(t)
	id, estranho := v.conflito(t), testebanco.Familia(t, v.pool).Responsavel
	exigirErro(t, v.chamar(t, estranho, "GET", "", ""), 404, "nao_encontrado", "")
	exigirErro(t, v.chamar(t, estranho, "POST", "", v.corpo(dose.Dada, 5)), 404, "nao_encontrado", "")
	exigirErro(t, v.chamar(t, estranho, "POST", "/"+id.String()+"/resolver", objeto{"resposta": "mesma_dose"}), 404, "nao_encontrado", "")
}

// A falha no banco vira 500 sem dado de saúde na resposta nem no log.
func TestHTTPFalhaSemConteudo(t *testing.T) {
	v := novaVisita(t)
	v.executar(t, `CREATE FUNCTION falhar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha com %', NEW.texto; END $$`)
	v.executar(t, `CREATE TRIGGER falha_forcada BEFORE INSERT ON registros FOR EACH ROW EXECUTE FUNCTION falhar()`)
	w := v.chamar(t, v.Responsavel, "POST", "", com(v.corpo(dose.Dada, 5), "texto", "Relato secreto"))
	exigirErro(t, w, 500, "erro_interno", "")
	v.semVazar(t)
}

// semVazar confere que o log tem as chamadas, e nenhum nome, relato ou id.
func (v visita) semVazar(t *testing.T) {
	t.Helper()
	log := v.saida.String()
	if !strings.Contains(log, "/doses") {
		t.Fatalf("o log não tem as chamadas: %q", log)
	}
	for _, proibido := range []string{remedioNome, "Losartana", "Cuidadora", "Fictíci", "Relato", "Tomou", "Braço", "enjoo", "8h05", "Mesma dose", v.Paciente.String(), v.remedio.String()} {
		if strings.Contains(log, proibido) {
			t.Errorf("o log traz %q: %s", proibido, log)
		}
	}
}
