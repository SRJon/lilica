package registro_test

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/registro"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

const engano = "Digitei errado"

var (
	prevista    = time.Date(2026, 12, 22, 11, 0, 0, 0, time.UTC) // 8h em São Paulo
	conflito    = web.Falha(http.StatusConflict, "conflito_aberto", "")
	jaAnulado   = web.Falha(http.StatusConflict, "registro_ja_anulado", "")
	proibido    = web.Falha(http.StatusForbidden, "papel_insuficiente", "")
	inexistente = web.Falha(http.StatusNotFound, "nao_encontrado", "")
)

func (c cenario) responsavel() acesso.Membro {
	return acesso.Membro{Usuario: c.Responsavel, Paciente: c.Paciente, Papel: "responsavel", Fuso: fusoSP}
}

func (c cenario) outra() acesso.Membro {
	return acesso.Membro{Usuario: c.Cuidadoras[1], Paciente: c.Paciente, Papel: "cuidadora", Fuso: fusoSP}
}

func (c cenario) executar(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := c.pool.Exec(t.Context(), sql, args...); err != nil {
		t.Fatal(err)
	}
}

// diario grava um registro sem estoque, da primeira cuidadora.
func (c cenario) diario(t *testing.T) uuid.UUID {
	t.Helper()
	id, _, err := registro.Registrar(t.Context(), c.pool, c.cuidadora, c.entrada("diario", `{"como_passou":"bem"}`), agora)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// remedioFixo é um remédio com 100 comprimidos, um por dia às 8h.
type remedioFixo struct{ remedio, prescricao uuid.UUID }

func (c cenario) remedioFixo(t *testing.T) remedioFixo {
	t.Helper()
	r := remedioFixo{uuid.New(), uuid.New()}
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Remédio fictício', 'comprimido', 'oral', 30, false, 10)`, r.remedio, c.Paciente)
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, quantidade, horarios, inicio, autor_id)
		VALUES ($1, $2, $3, $1, 'fixa', 1, '{08:00}', '2026-12-01', $4)`, r.prescricao, c.Paciente, r.remedio, c.Responsavel)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, 100, 'entrada', '2026-12-01T12:00:00Z', $4)`, uuid.New(), c.Paciente, r.remedio, c.Responsavel)
	return r
}

func (r remedioFixo) envio(resultado string, minuto int) dose.Entrada {
	hora := prevista
	e := dose.Entrada{ID: uuid.New(), Prescricao: r.prescricao, PrevistaPara: &hora, OcorridoEm: prevista.Add(time.Duration(minuto) * time.Minute),
		Resultado: resultado, Origem: dose.NaHora}
	if resultado != dose.Dada {
		e.Motivo = "Estava com enjoo"
	}
	return e
}

// dar grava o relato da dose das 8h, com o fato no minuto dado.
func (c cenario) dar(t *testing.T, m acesso.Membro, r remedioFixo, resultado string, minuto int) uuid.UUID {
	t.Helper()
	e := r.envio(resultado, minuto)
	if _, err := dose.Registrar(t.Context(), c.pool, m, e, agora); err != nil {
		t.Fatal(err)
	}
	return e.ID
}

func (c cenario) anular(t *testing.T, m acesso.Membro, id uuid.UUID) {
	t.Helper()
	if err := registro.Anular(t.Context(), c.pool, m, id, engano, agora); err != nil {
		t.Fatal(err)
	}
}

// retrato é tudo que o paciente tem em registros e movimentos.
func (c cenario) retrato(t *testing.T) (s string) {
	t.Helper()
	err := c.pool.QueryRow(t.Context(), `SELECT
		coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM registros r WHERE paciente_id = $1), '[]')::text ||
		coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM movimentos_estoque m WHERE paciente_id = $1), '[]')::text`,
		c.Paciente).Scan(&s)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// recusar exige a falha e nenhuma alteração no paciente do cenário.
func (c cenario) recusar(t *testing.T, m acesso.Membro, id uuid.UUID, motivo string, esperado error) {
	t.Helper()
	antes := c.retrato(t)
	if err := registro.Anular(t.Context(), c.pool, m, id, motivo, agora); !reflect.DeepEqual(err, esperado) {
		t.Fatalf("err = %v, quer %v", err, esperado)
	}
	if c.retrato(t) != antes {
		t.Fatal("a falha alterou o banco")
	}
}

func (c cenario) exigirSaldo(t *testing.T, r remedioFixo, esperado int64) {
	t.Helper()
	err := pgx.BeginFunc(t.Context(), c.pool, func(tx pgx.Tx) error {
		saldo, err := estoque.Saldo(t.Context(), tx, r.remedio)
		if err == nil && !saldo.Equal(decimal.NewFromInt(esperado)) {
			t.Errorf("saldo = %s, quer %d", saldo, esperado)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func (c cenario) devolucoes(t *testing.T, id uuid.UUID) int {
	t.Helper()
	return c.contar(t, `SELECT count(*) FROM movimentos_estoque WHERE registro_id = $1 AND motivo = 'devolucao'`, id)
}

// exigirResolucao confere a resolução com quem resolveu e quando. Vazia é conflito aberto.
func (c cenario) exigirResolucao(t *testing.T, id uuid.UUID, esperada string, por uuid.UUID) {
	t.Helper()
	var resolucao *string
	var autor *uuid.UUID
	var quando *time.Time
	err := c.pool.QueryRow(t.Context(), `SELECT conflito_resolucao, conflito_resolvido_por, conflito_resolvido_em FROM registros WHERE id = $1`, id).
		Scan(&resolucao, &autor, &quando)
	if err != nil {
		t.Fatal(err)
	}
	if esperada == "" {
		if resolucao != nil {
			t.Fatalf("resolução = %s, quer conflito aberto", *resolucao)
		}
		return
	}
	if resolucao == nil || *resolucao != esperada || *autor != por || !quando.Equal(agora) {
		t.Fatalf("resolução = %v por %v em %v, quer %s", resolucao, autor, quando, esperada)
	}
}

func (c cenario) anulado(t *testing.T, id uuid.UUID) bool {
	t.Helper()
	return c.contar(t, `SELECT count(*) FROM registros WHERE id = $1 AND anulado_em IS NOT NULL`, id) == 1
}

// RF-04
func TestSemMotivo(t *testing.T) {
	c := novo(t)
	id := c.diario(t)
	for _, motivo := range []string{"", " \t\n", "a\x00b", strings.Repeat("é", 501)} {
		c.recusar(t, c.cuidadora, id, motivo, invalido("motivo"))
	}
	if err := registro.Anular(t.Context(), c.pool, c.cuidadora, id, strings.Repeat("é", 500), agora); err != nil {
		t.Fatalf("500 caracteres: err = %v", err)
	}
}

// RF-04: fora dos três campos da anulação, a linha fica idêntica.
func TestOriginalVisivel(t *testing.T) {
	c := novo(t)
	id := c.diario(t)
	const original = `SELECT (to_jsonb(r) - '{anulado_em,anulado_por,anulado_motivo}'::text[])::text FROM registros r WHERE id = $1`
	var antes, depois, motivo string
	if err := c.pool.QueryRow(t.Context(), original, id).Scan(&antes); err != nil {
		t.Fatal(err)
	}
	c.anular(t, c.responsavel(), id)
	if err := c.pool.QueryRow(t.Context(), original, id).Scan(&depois); err != nil {
		t.Fatal(err)
	}
	if antes != depois {
		t.Errorf("original = %s, antes %s", depois, antes)
	}
	var por uuid.UUID
	var quando time.Time
	err := c.pool.QueryRow(t.Context(), `SELECT anulado_por, anulado_em, anulado_motivo FROM registros WHERE id = $1`, id).Scan(&por, &quando, &motivo)
	if err != nil {
		t.Fatal(err)
	}
	if por != c.Responsavel || !quando.Equal(agora) || motivo != engano {
		t.Errorf("anulação = %v %v %q", por, quando, motivo)
	}
}

// RF-04
func TestCuidadoraNoAlheio(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	c.recusar(t, c.outra(), c.diario(t), engano, proibido)
	c.recusar(t, c.outra(), c.dar(t, c.cuidadora, r, dose.Dada, 0), engano, proibido)
	c.anular(t, c.cuidadora, c.diario(t))
}

// RF-04
func TestResponsavelNoAlheio(t *testing.T) {
	c := novo(t)
	id := c.diario(t)
	c.anular(t, c.responsavel(), id)
	if !c.anulado(t, id) {
		t.Fatal("não anulou")
	}
}

// RF-02: o registro de outra família é igual ao que não existe.
func TestAnularDeOutraFamilia(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	outra := testebanco.Familia(t, c.pool)
	ids := []uuid.UUID{c.diario(t), c.dar(t, c.cuidadora, r, dose.Dada, 0)}
	intrusos := []acesso.Membro{
		{Usuario: outra.Responsavel, Paciente: outra.Paciente, Papel: "responsavel", Fuso: fusoSP},
		// A autora, com acesso também à outra família.
		{Usuario: c.Cuidadoras[0], Paciente: outra.Paciente, Papel: "cuidadora", Fuso: fusoSP},
	}
	for _, m := range intrusos {
		for _, id := range ids {
			c.recusar(t, m, id, engano, inexistente)
		}
	}
	c.recusar(t, c.responsavel(), uuid.New(), engano, inexistente)
}

// RF-06
func TestDoseDevolve(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	id := c.dar(t, c.cuidadora, r, dose.Dada, 5)
	c.exigirSaldo(t, r, 99)
	c.anular(t, c.responsavel(), id)
	c.exigirSaldo(t, r, 100)
	var quando time.Time
	var autor uuid.UUID
	err := c.pool.QueryRow(t.Context(), `SELECT ocorrido_em, autor_id FROM movimentos_estoque WHERE registro_id = $1 AND motivo = 'devolucao'`, id).
		Scan(&quando, &autor)
	if err != nil {
		t.Fatal(err)
	}
	if !quando.Equal(prevista.Add(5*time.Minute)) || autor != c.Responsavel {
		t.Errorf("devolução em %v por %v", quando, autor)
	}
	// O horário voltou a ficar livre: a dose nova vale e baixa.
	nova := c.dar(t, c.cuidadora, r, dose.Dada, 10)
	c.exigirSaldo(t, r, 99)
	if n := c.contar(t, `SELECT count(*) FROM registros WHERE id = $1 AND conflito_com IS NULL`, nova); n != 1 {
		t.Error("a dose nova entrou em conflito com a anulada")
	}
}

// RF-06: a recusa não baixou, e a anulação dela não devolve.
func TestAnularRecusa(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	for _, resultado := range []string{dose.Recusada, dose.NaoDada} {
		id := c.dar(t, c.cuidadora, r, resultado, 0)
		c.anular(t, c.cuidadora, id)
		if n := c.devolucoes(t, id); n != 0 || !c.anulado(t, id) {
			t.Errorf("%s: devoluções = %d", resultado, n)
		}
	}
	c.exigirSaldo(t, r, 100)
}

// RF-06 e RF-27: a contagem posterior já viu o comprimido, e a devolução não soma de novo.
func TestAnularAntesDaContagem(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	id := c.dar(t, c.cuidadora, r, dose.Dada, 0)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, 40, 'contagem', $4, $5)`, uuid.New(), c.Paciente, r.remedio, prevista.Add(time.Hour), c.Responsavel)
	c.anular(t, c.cuidadora, id)
	c.exigirSaldo(t, r, 40)
	if n := c.devolucoes(t, id); n != 1 {
		t.Errorf("devoluções = %d, quer 1", n)
	}
}

// RF-09: a devolução tira o remédio do prazo, e a reposição aberta sai.
func TestAnularReavaliaReposicao(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	// Sobram 11 com a dose de ontem dada: 10 depois da de hoje, que é o prazo.
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, 12, 'contagem', '2026-12-20T12:00:00Z', $4)`, uuid.New(), c.Paciente, r.remedio, c.Responsavel)
	e := r.envio(dose.Dada, 0)
	ontem := prevista.AddDate(0, 0, -1)
	e.PrevistaPara, e.OcorridoEm = &ontem, ontem
	if _, err := dose.Registrar(t.Context(), c.pool, c.cuidadora, e, agora); err != nil {
		t.Fatal(err)
	}
	const abertas = `SELECT count(*) FROM reposicoes WHERE remedio_id = $1 AND situacao = 'aberta'`
	if n := c.contar(t, abertas, r.remedio); n != 1 {
		t.Fatalf("reposições abertas antes = %d, quer 1", n)
	}
	c.anular(t, c.cuidadora, e.ID)
	if n := c.contar(t, abertas, r.remedio); n != 0 {
		t.Fatalf("reposições abertas depois = %d, quer 0", n)
	}
}

// RF-04
func TestAnularDuasVezes(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	for _, id := range []uuid.UUID{c.diario(t), c.dar(t, c.cuidadora, r, dose.Dada, 0)} {
		c.anular(t, c.cuidadora, id)
		c.recusar(t, c.responsavel(), id, "Outro motivo", jaAnulado)
	}
	c.exigirSaldo(t, r, 100)
}

// RF-05
func TestDadaComConflitoAberto(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	primeira := c.dar(t, c.cuidadora, r, dose.Dada, 0)
	segunda := c.dar(t, c.outra(), r, dose.Dada, 5)
	recusa := c.dar(t, c.outra(), r, dose.Recusada, 10)
	c.recusar(t, c.responsavel(), primeira, engano, conflito)
	c.exigirResolucao(t, segunda, "", uuid.Nil)
	c.exigirResolucao(t, recusa, "", uuid.Nil)
}

// RF-05: sem a dose dada, a recusa volta a valer.
func TestDadaComRecusaEmConflito(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	dada := c.dar(t, c.cuidadora, r, dose.Dada, 0)
	recusa := c.dar(t, c.outra(), r, dose.Recusada, 10)
	c.anular(t, c.cuidadora, dada)
	c.exigirSaldo(t, r, 100)
	c.exigirResolucao(t, recusa, "dose_anulada", c.Cuidadoras[0])
	if !c.anulado(t, dada) || c.anulado(t, recusa) {
		t.Error("só a dose dada devia sair")
	}
}

// RF-30: a recusa anterior à dose não teve conflito, e segue igual sem a dose.
func TestAnularDoseDepoisDaRecusa(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	recusa := c.dar(t, c.outra(), r, dose.Recusada, 0)
	dada := c.dar(t, c.cuidadora, r, dose.Dada, 5)
	c.anular(t, c.cuidadora, dada)
	c.exigirSaldo(t, r, 100)
	c.exigirResolucao(t, recusa, "", uuid.Nil)
	if c.anulado(t, recusa) {
		t.Error("a recusa saiu junto")
	}
}

// RF-05 e RF-06: o segundo relato nunca baixou. Sem ele, a primeira pode ser anulada.
func TestAnularSegundoRelato(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	primeira := c.dar(t, c.cuidadora, r, dose.Dada, 0)
	for _, resultado := range []string{dose.Dada, dose.Recusada} {
		segundo := c.dar(t, c.outra(), r, resultado, 5)
		c.anular(t, c.outra(), segundo)
		c.exigirSaldo(t, r, 99)
		c.exigirResolucao(t, segundo, "mesma_dose", c.Cuidadoras[1])
		if n := c.devolucoes(t, segundo); n != 0 {
			t.Errorf("%s: devoluções = %d, quer 0", resultado, n)
		}
	}
	if c.anulado(t, primeira) {
		t.Fatal("a dose válida saiu junto")
	}
	c.anular(t, c.cuidadora, primeira)
	c.exigirSaldo(t, r, 100)
}

// RF-06 e RF-20: a dose a mais baixou, e a anulação devolve só a dela.
func TestAnularDoseAMais(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	primeira := c.dar(t, c.cuidadora, r, dose.Dada, 0)
	segunda := c.dar(t, c.outra(), r, dose.Dada, 5)
	resolvido := agora.Add(-time.Hour)
	c.executar(t, `UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = $2, conflito_resolvido_em = $3 WHERE id = $1`,
		segunda, c.Responsavel, resolvido)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, registro_id, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, -1, 'dose', $4, $5, $6)`, uuid.New(), c.Paciente, r.remedio, segunda, prevista.Add(5*time.Minute), c.Responsavel)
	c.exigirSaldo(t, r, 98)
	c.anular(t, c.outra(), segunda)
	c.exigirSaldo(t, r, 99)
	if n := c.contar(t, `SELECT count(*) FROM registros WHERE id = $1 AND conflito_resolucao = 'dose_a_mais' AND conflito_resolvido_em = $2`, segunda, resolvido); n != 1 {
		t.Error("a anulação mudou a resolução antiga")
	}
	c.anular(t, c.cuidadora, primeira)
	c.exigirSaldo(t, r, 100)
}

// RF-05: conflito já respondido não prende a primeira, e a dose a mais segue valendo.
func TestAnularPrimeiraComDoseAMais(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	primeira := c.dar(t, c.cuidadora, r, dose.Dada, 0)
	segunda := c.dar(t, c.outra(), r, dose.Dada, 5)
	c.executar(t, `UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = $2, conflito_resolvido_em = $3 WHERE id = $1`,
		segunda, c.Responsavel, agora)
	c.anular(t, c.cuidadora, primeira)
	c.exigirResolucao(t, segunda, "dose_a_mais", c.Responsavel)
	if c.anulado(t, segunda) {
		t.Error("a dose a mais saiu junto")
	}
}

// segurar trava a linha como outra transação faria. A função devolvida solta.
func (c cenario) segurar(t *testing.T, tabela string, id uuid.UUID) (pgx.Tx, func()) {
	t.Helper()
	tx, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	if _, err := tx.Exec(t.Context(), `SELECT 1 FROM `+tabela+` WHERE id = $1 FOR UPDATE`, id); err != nil {
		t.Fatal(err)
	}
	return tx, func() {
		if err := tx.Commit(t.Context()); err != nil {
			t.Error(err)
		}
	}
}

// esperarParadas volta quando n conexões esperam uma trava. O PostgreSQL guarda
// pg_stat_activity até o fim da transação: sem limpar, a conexão nova não aparece.
func esperarParadas(t *testing.T, tx pgx.Tx, n int) {
	t.Helper()
	for range 500 {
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

// Duas anulações paradas na mesma trava: uma vale, a outra volta 409.
func TestAnularAoMesmoTempo(t *testing.T) {
	c := novo(t)
	r := c.remedioFixo(t)
	diario, dada := c.diario(t), c.dar(t, c.cuidadora, r, dose.Dada, 0)
	casos := []struct {
		tabela    string
		preso, id uuid.UUID
	}{{"registros", diario, diario}, {"remedios", r.remedio, dada}}
	for _, caso := range casos {
		tx, soltar := c.segurar(t, caso.tabela, caso.preso)
		var erros [2]error
		var espera sync.WaitGroup
		for i, m := range []acesso.Membro{c.cuidadora, c.responsavel()} {
			espera.Go(func() { erros[i] = registro.Anular(t.Context(), c.pool, m, caso.id, engano, agora) })
		}
		esperarParadas(t, tx, 2)
		soltar()
		espera.Wait()
		if erros[0] != nil {
			erros[0], erros[1] = erros[1], erros[0]
		}
		if erros[0] != nil || !reflect.DeepEqual(erros[1], jaAnulado) {
			t.Errorf("%s: erros = %v", caso.tabela, erros)
		}
	}
	c.exigirSaldo(t, r, 100)
	if n := c.devolucoes(t, dada); n != 1 {
		t.Errorf("devoluções = %d, quer 1", n)
	}
}

// Anular a dose enquanto outra pessoa registra a mesma. As duas ordens deixam
// uma dose válida com uma baixa, e nunca um conflito com a anulada.
func TestAnularEnquantoRegistra(t *testing.T) {
	for _, anulaAntes := range []bool{true, false} {
		c := novo(t)
		r := c.remedioFixo(t)
		primeira, segunda := c.dar(t, c.cuidadora, r, dose.Dada, 0), r.envio(dose.Dada, 5)
		tx, soltar := c.segurar(t, "remedios", r.remedio)
		var erroAnular, erroRegistrar error
		var saida dose.Resultado
		acoes := []func(){
			func() { erroAnular = registro.Anular(t.Context(), c.pool, c.cuidadora, primeira, engano, agora) },
			func() { saida, erroRegistrar = dose.Registrar(t.Context(), c.pool, c.outra(), segunda, agora) },
		}
		if !anulaAntes {
			acoes[0], acoes[1] = acoes[1], acoes[0]
		}
		var espera sync.WaitGroup
		for i, acao := range acoes {
			espera.Go(acao)
			esperarParadas(t, tx, i+1) // a fila da trava segue a ordem de chegada
		}
		soltar()
		espera.Wait()
		if erroRegistrar != nil {
			t.Fatal(erroRegistrar)
		}
		if anulaAntes {
			if erroAnular != nil || saida.ConflitoCom != nil || !c.anulado(t, primeira) {
				t.Errorf("anula antes: err = %v, conflito = %v", erroAnular, saida.ConflitoCom)
			}
		} else if !reflect.DeepEqual(erroAnular, conflito) || saida.ConflitoCom == nil || c.anulado(t, primeira) {
			t.Errorf("registra antes: err = %v, conflito = %v", erroAnular, saida.ConflitoCom)
		}
		c.exigirSaldo(t, r, 99)
	}
}

// O motivo é dado de saúde. Falha de regra e falha do banco não levam o texto.
func TestMotivoForaDoLog(t *testing.T) {
	c := novo(t)
	const segredo = "motivo-secreto"
	id := c.diario(t)
	var saida bytes.Buffer
	anterior := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&saida, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(anterior) })
	// O banco recusa a linha e cita o conteúdo dela no detalhe do erro.
	c.executar(t, `ALTER TABLE registros ADD CONSTRAINT teste_recusa CHECK (anulado_em IS NULL)`)
	err := registro.Anular(t.Context(), c.pool, c.cuidadora, id, segredo, agora)
	if err == nil {
		t.Fatal("anulou")
	}
	w := httptest.NewRecorder()
	web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", nil))
	if w.Code != http.StatusInternalServerError {
		t.Errorf("status = %d", w.Code)
	}
	for onde, texto := range map[string]string{"erro": err.Error(), "log": saida.String(), "resposta": w.Body.String()} {
		if strings.Contains(texto, segredo) {
			t.Errorf("o motivo saiu em %s: %s", onde, texto)
		}
	}
}
