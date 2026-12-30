package dose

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
	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

// cenarioOral troca a via do remédio: a injetável tem regra própria (RF-37).
func cenarioOral(t *testing.T) (cenario, uuid.UUID) {
	t.Helper()
	c := novoCenario(t)
	c.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, c.remedio)
	return c, c.fixa(t, 0, nil, "08:00", "20:00")
}

func (c cenario) cuidadora(n int) acesso.Membro {
	return acesso.Membro{Usuario: c.Cuidadoras[n], Paciente: c.Paciente, Papel: "cuidadora", Fuso: saoPaulo}
}

// plantao abre o plantão da cuidadora n. A fila de avisos usa o relógio do banco.
func (c cenario) plantao(t *testing.T, n int) {
	t.Helper()
	c.executar(t, `INSERT INTO plantoes (paciente_id, cuidadora_id, inicio) VALUES ($1, $2, now())`, c.Paciente, c.Cuidadoras[n])
}

// envio é a dose das 8h do dia zero, com o fato na hora dada.
func envio(prescricao uuid.UUID, resultado string, ocorrido time.Time) Entrada {
	prevista := em(0, 8, 0)
	e := Entrada{
		ID: uuid.New(), Prescricao: prescricao, PrevistaPara: &prevista, OcorridoEm: ocorrido,
		Resultado: resultado, Origem: NaHora,
	}
	if resultado != Dada {
		e.Motivo = "Estava com enjoo"
	}
	return e
}

// registrar envia às 12h do dia zero.
func (c cenario) registrar(t *testing.T, m acesso.Membro, e Entrada) Resultado {
	t.Helper()
	r, err := Registrar(t.Context(), c.pool, m, e, em(0, 12, 0))
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// recusar exige a falha de API e nenhuma gravação a mais.
func (c cenario) recusar(t *testing.T, m acesso.Membro, e Entrada, status int, codigo, detalhe string) {
	t.Helper()
	antes := c.contar(t)
	r, err := Registrar(t.Context(), c.pool, m, e, em(0, 12, 0))
	if err == nil {
		t.Fatalf("aceitou o envio: %+v", r)
	}
	conferirFalha(t, err, status, codigo, detalhe)
	if r != (Resultado{}) {
		t.Errorf("a falha trouxe dado do registro: %+v", r)
	}
	if depois := c.contar(t); depois != antes {
		t.Errorf("gravou na falha: %+v, antes %+v", depois, antes)
	}
}

func conferirFalha(t *testing.T, err error, status int, codigo, detalhe string) {
	t.Helper()
	w := httptest.NewRecorder()
	web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).
		ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", nil))
	var corpo struct{ Codigo, Detalhe string }
	if err := json.Unmarshal(w.Body.Bytes(), &corpo); err != nil {
		t.Fatal(err)
	}
	if w.Code != status || corpo.Codigo != codigo || corpo.Detalhe != detalhe {
		t.Fatalf("resposta = %d %s, esperado %d %s %q", w.Code, w.Body, status, codigo, detalhe)
	}
}

// totais é o que o paciente tem gravado.
type totais struct {
	registros, conflitos, baixas, avisos int
	saldo                                string
}

func (c cenario) contar(t *testing.T) (n totais) {
	t.Helper()
	err := c.pool.QueryRow(t.Context(), `SELECT
			(SELECT count(*) FROM registros WHERE paciente_id = $1),
			(SELECT count(*) FROM registros WHERE paciente_id = $1 AND conflito_com IS NOT NULL),
			(SELECT count(*) FROM movimentos_estoque WHERE paciente_id = $1),
			(SELECT count(*) FROM notificacoes WHERE paciente_id = $1 AND tipo = 'dose_conflito'),
			(SELECT coalesce(sum(quantidade), 0)::float8::text FROM movimentos_estoque WHERE paciente_id = $1)`, c.Paciente).
		Scan(&n.registros, &n.conflitos, &n.baixas, &n.avisos, &n.saldo)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func (c cenario) conferirTotais(t *testing.T, esperado totais) {
	t.Helper()
	if obtido := c.contar(t); obtido != esperado {
		t.Fatalf("gravado = %+v, esperado %+v", obtido, esperado)
	}
}

func (c cenario) conflitoDe(t *testing.T, registro uuid.UUID) *uuid.UUID {
	t.Helper()
	var com *uuid.UUID
	if err := c.pool.QueryRow(t.Context(), `SELECT conflito_com FROM registros WHERE id = $1`, registro).Scan(&com); err != nil {
		t.Fatal(err)
	}
	return com
}

func (c cenario) exigirConflito(t *testing.T, registro, com uuid.UUID) {
	t.Helper()
	if obtido := c.conflitoDe(t, registro); obtido == nil || *obtido != com {
		t.Fatalf("conflito de %s = %v, esperado %s", registro, obtido, com)
	}
}

// segurarRemedio trava o remédio como outra transação faria, até o fim da transação devolvida.
func (c cenario) segurarRemedio(t *testing.T) pgx.Tx {
	t.Helper()
	tx, err := c.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	if _, err := tx.Exec(t.Context(), `SELECT 1 FROM remedios WHERE id = $1 FOR UPDATE`, c.remedio); err != nil {
		t.Fatal(err)
	}
	return tx
}

// esperarParadas volta quando n conexões esperam uma trava.
func esperarParadas(t *testing.T, tx pgx.Tx, n int) {
	t.Helper()
	for range 500 {
		// Sem limpar, a transação não vê a conexão que chegou depois.
		if _, err := tx.Exec(t.Context(), `SELECT pg_stat_clear_snapshot()`); err != nil {
			t.Fatal(err)
		}
		var paradas int
		err := tx.QueryRow(t.Context(), `SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid)
			WHERE a.datname = current_database() AND NOT l.granted`).Scan(&paradas)
		if err != nil {
			t.Fatal(err)
		}
		if paradas >= n {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("menos de %d envios esperaram a trava", n)
}

// RF-06. O brief chama este caso de TestDada, nome que dia_test.go já usa.
func TestDadaBaixa(t *testing.T) {
	c, p := cenarioOral(t)
	e := envio(p, Dada, em(0, 8, 5))
	e.Texto, e.Local = "Tomou com água", "Braço"
	r := c.registrar(t, c.cuidadora(0), e)
	if r.Registro != e.ID || !r.Novo || r.ConflitoCom != nil {
		t.Errorf("resultado = %+v", r)
	}
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})

	var registro, remedio, autorDaBaixa uuid.UUID
	var motivo string
	var ocorrido time.Time
	err := c.pool.QueryRow(t.Context(), `SELECT registro_id, remedio_id, autor_id, motivo, ocorrido_em FROM movimentos_estoque`).
		Scan(&registro, &remedio, &autorDaBaixa, &motivo, &ocorrido)
	if err != nil {
		t.Fatal(err)
	}
	if registro != e.ID || remedio != c.remedio || autorDaBaixa != c.Cuidadoras[0] || motivo != "dose" || !ocorrido.Equal(em(0, 8, 5)) {
		t.Errorf("baixa = %s %s %s %s %v", registro, remedio, autorDaBaixa, motivo, ocorrido)
	}
	g := c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "20:00=pendente")[0].Relatos[0].Registro
	if g.AutorID != c.Cuidadoras[0] || g.Quantidade == nil || g.Quantidade.String() != "0.5" || g.Texto != "Tomou com água" ||
		g.Motivo != "" || g.LocalAplicacao == nil || *g.LocalAplicacao != "Braço" || g.ForaDoLimite || !g.OcorridoEm.Equal(em(0, 8, 5)) {
		t.Errorf("registro = %+v", g)
	}
	// O saldo negativo abre a reposição, na mesma transação (RF-09).
	var reposicoes int
	if err := c.pool.QueryRow(t.Context(), `SELECT count(*) FROM reposicoes WHERE remedio_id = $1`, c.remedio).Scan(&reposicoes); err != nil {
		t.Fatal(err)
	}
	if reposicoes != 1 {
		t.Errorf("reposições = %d", reposicoes)
	}
}

// 23h50 em São Paulo já é o dia seguinte em UTC.
func TestDiaNoFusoDoPaciente(t *testing.T) {
	c, _ := cenarioOral(t)
	p := c.fixa(t, 0, nil, "23:50")
	e, prevista := envio(p, Dada, em(0, 23, 50)), em(0, 23, 50)
	e.PrevistaPara = &prevista
	if _, err := Registrar(t.Context(), c.pool, c.cuidadora(0), e, em(0, 23, 55)); err != nil {
		t.Fatal(err)
	}
	if g := c.doDia(t, 0, em(0, 23, 55))[2].Relatos[0].Registro; g.Dia.Format(time.DateOnly) != "2026-03-02" {
		t.Errorf("dia = %v", g.Dia)
	}
}

// RF-06
func TestFalhaNaBaixa(t *testing.T) {
	c, p := cenarioOral(t)
	c.plantao(t, 0)
	recusa := envio(p, Recusada, em(0, 9, 0))
	c.registrar(t, c.cuidadora(1), recusa)
	c.executar(t, `CREATE FUNCTION falhar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha forçada'; END $$`)
	c.executar(t, `CREATE TRIGGER falha_forcada BEFORE INSERT ON movimentos_estoque FOR EACH ROW EXECUTE FUNCTION falhar()`)
	r, err := Registrar(t.Context(), c.pool, c.cuidadora(0), envio(p, Dada, em(0, 8, 0)), em(0, 12, 0))
	if err == nil || !strings.Contains(err.Error(), "falha forçada") || r != (Resultado{}) {
		t.Fatalf("resultado = %+v, erro %v", r, err)
	}
	// Nem o registro, nem o conflito da recusa, nem o aviso ficam.
	c.conferirTotais(t, totais{registros: 1, saldo: "0"})
	c.conferir(t, 0, em(0, 12, 0), "08:00=recusada", "20:00=pendente")
}

// RF-07
func TestMesmoId(t *testing.T) {
	c, p := cenarioOral(t)
	c.plantao(t, 1)
	primeira := envio(p, Dada, em(0, 8, 0))
	c.registrar(t, c.cuidadora(0), primeira)
	segunda := envio(p, Dada, em(0, 8, 10))
	c.registrar(t, c.cuidadora(1), segunda)
	esperado := totais{registros: 2, conflitos: 1, baixas: 1, avisos: 2, saldo: "-0.5"}
	c.conferirTotais(t, esperado)

	// A troca de prescrição entre os dois envios não invalida a repetição.
	c.encerrar(t, p, em(0, 8, 30))
	if r := c.registrar(t, c.cuidadora(0), primeira); r.Novo || r.Registro != primeira.ID || r.ConflitoCom != nil {
		t.Errorf("repetição da primeira = %+v", r)
	}
	if r := c.registrar(t, c.cuidadora(1), segunda); r.Novo || r.ConflitoCom == nil || *r.ConflitoCom != primeira.ID {
		t.Errorf("repetição da segunda = %+v", r)
	}
	c.conferirTotais(t, esperado)
}

// RF-07: o app reenvia sem saber que o primeiro envio ainda está em curso.
func TestMesmoIdAoMesmoTempo(t *testing.T) {
	c, p := cenarioOral(t)
	e := envio(p, Dada, em(0, 8, 0))
	tx := c.segurarRemedio(t)
	var saidas [2]Resultado
	var erros [2]error
	var espera sync.WaitGroup
	for i := range saidas {
		espera.Go(func() { saidas[i], erros[i] = Registrar(t.Context(), c.pool, c.cuidadora(0), e, em(0, 12, 0)) })
	}
	esperarParadas(t, tx, 2)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	if erros[0] != nil || erros[1] != nil || saidas[0].Novo == saidas[1].Novo || saidas[0].Registro != saidas[1].Registro {
		t.Fatalf("saídas = %+v, erros = %v", saidas, erros)
	}
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
}

// RF-07
func TestMesmoIdDeOutroAutor(t *testing.T) {
	c, p := cenarioOral(t)
	e := envio(p, Dada, em(0, 8, 0))
	c.registrar(t, c.cuidadora(0), e)
	c.recusar(t, c.cuidadora(1), e, 409, "id_em_uso", "")

	// Outro paciente, com o mesmo autor.
	outra := cenarioEm(t, c.pool)
	outra.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, outra.remedio)
	alheia := envio(outra.fixa(t, 0, nil, "08:00"), Dada, em(0, 8, 0))
	alheia.ID = e.ID
	m := outra.cuidadora(0)
	m.Usuario = c.Cuidadoras[0]
	outra.recusar(t, m, alheia, 409, "id_em_uso", "")
}

// Voltar 200 aqui faria o app dar por gravada uma dose que não está.
func TestMesmoIdDeOutraDose(t *testing.T) {
	c, p := cenarioOral(t)
	e := envio(p, Dada, em(0, 8, 0))
	c.registrar(t, c.cuidadora(0), e)

	noite, outroHorario := em(0, 20, 0), e
	outroHorario.PrevistaPara = &noite
	outroResultado := e
	outroResultado.Resultado, outroResultado.Motivo = Recusada, "Enjoo"
	outraPrescricao := e
	outraPrescricao.Prescricao = c.fixa(t, 0, nil, "08:00")
	semHorario := e
	semHorario.PrevistaPara = nil
	for _, outro := range []Entrada{outroHorario, outroResultado, outraPrescricao, semHorario} {
		c.recusar(t, c.cuidadora(0), outro, 409, "id_em_uso", "")
	}

	// O id de um registro que não é dose.
	refeicao := envio(p, Dada, em(0, 8, 0))
	c.executar(t, `INSERT INTO registros (id, paciente_id, tipo, autor_id, ocorrido_em, dia) VALUES ($1, $2, 'diario', $3, $4, $5)`,
		refeicao.ID, c.Paciente, c.Cuidadoras[0], em(0, 8, 0), data(0))
	c.recusar(t, c.cuidadora(0), refeicao, 409, "id_em_uso", "")
}

// RF-05
func TestDuasConfirmacoes(t *testing.T) {
	c, p := cenarioOral(t)
	c.plantao(t, 1)
	primeira, segunda := envio(p, Dada, em(0, 8, 5)), envio(p, Dada, em(0, 8, 0))
	c.registrar(t, c.cuidadora(0), primeira)
	r := c.registrar(t, c.cuidadora(1), segunda)
	if !r.Novo || r.ConflitoCom == nil || *r.ConflitoCom != primeira.ID {
		t.Errorf("resultado = %+v", r)
	}
	c.exigirConflito(t, segunda.ID, primeira.ID)
	c.conferirTotais(t, totais{registros: 2, conflitos: 1, baixas: 1, avisos: 2, saldo: "-0.5"})

	linhas, err := c.pool.Query(t.Context(), `SELECT destinatario_id FROM notificacoes WHERE tipo = 'dose_conflito'`)
	if err != nil {
		t.Fatal(err)
	}
	avisados, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		t.Fatal(err)
	}
	// A de plantão recebe mesmo sendo a autora do segundo relato.
	if !slices.Contains(avisados, c.Responsavel) || !slices.Contains(avisados, c.Cuidadoras[1]) {
		t.Errorf("avisados = %v", avisados)
	}
	// O terceiro relato aponta para a dose válida, e não para a que está em conflito.
	terceira := envio(p, Dada, em(0, 8, 20))
	c.registrar(t, c.cuidadora(2), terceira)
	c.exigirConflito(t, terceira.ID, primeira.ID)
}

// RF-05: a dose a mais segue dada depois da anulação da primeira. O índice do
// banco não vê este caso, e o relato novo baixaria de novo.
func TestSobrouSoADoseAMais(t *testing.T) {
	c, p := cenarioOral(t)
	primeira, segunda := envio(p, Dada, em(0, 8, 0)), envio(p, Dada, em(0, 8, 5))
	c.registrar(t, c.cuidadora(0), primeira)
	c.registrar(t, c.cuidadora(1), segunda)
	c.executar(t, `UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = $2, conflito_resolvido_em = now() WHERE id = $1`,
		segunda.ID, c.Responsavel)
	c.anular(t, primeira.ID)
	terceira := envio(p, Dada, em(0, 8, 10))
	c.registrar(t, c.cuidadora(2), terceira)
	c.exigirConflito(t, terceira.ID, segunda.ID)
	if n := c.contar(t); n.baixas != 1 {
		t.Errorf("baixas = %d", n.baixas)
	}
}

// RF-05
func TestDuasAoMesmoTempo(t *testing.T) {
	c, p := cenarioOral(t)
	const envios = 20
	// Com o remédio preso, os envios se acumulam e disputam a mesma dose. Sem a
	// trava, todos leriam a dose livre antes da primeira gravação.
	tx := c.segurarRemedio(t)
	var saidas [envios]Resultado
	var erros [envios]error
	var espera sync.WaitGroup
	for i := range envios {
		espera.Go(func() {
			e := envio(p, Dada, em(0, 8, i))
			saidas[i], erros[i] = Registrar(t.Context(), c.pool, c.cuidadora(i%3), e, em(0, 12, 0))
		})
	}
	esperarParadas(t, tx, 3)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()

	conflitos := 0
	for i := range envios {
		if erros[i] != nil {
			t.Fatal(erros[i])
		}
		if saidas[i].ConflitoCom != nil {
			conflitos++
		}
	}
	if conflitos != envios-1 {
		t.Errorf("conflitos = %d", conflitos)
	}
	// Sem plantão, cada conflito avisa só o responsável.
	c.conferirTotais(t, totais{registros: envios, conflitos: envios - 1, baixas: 1, avisos: envios - 1, saldo: "-0.5"})
}

// RF-30
func TestRecusaDepoisDada(t *testing.T) {
	for _, resultado := range []string{Recusada, NaoDada} {
		t.Run(resultado, func(t *testing.T) {
			c, p := cenarioOral(t)
			recusa := envio(p, resultado, em(0, 8, 0))
			if r := c.registrar(t, c.cuidadora(0), recusa); !r.Novo || r.ConflitoCom != nil {
				t.Errorf("recusa = %+v", r)
			}
			// RF-06: a dose que não foi dada não baixa.
			c.conferirTotais(t, totais{registros: 1, saldo: "0"})
			g := c.conferir(t, 0, em(0, 12, 0), "08:00="+resultado, "20:00=pendente")[0].Relatos[0].Registro
			if g.Quantidade != nil || g.Motivo != "Estava com enjoo" {
				t.Errorf("recusa gravada = %+v", g)
			}
			if r := c.registrar(t, c.cuidadora(1), envio(p, Dada, em(0, 8, 30))); r.ConflitoCom != nil {
				t.Errorf("dada = %+v", r)
			}
			c.conferirTotais(t, totais{registros: 2, baixas: 1, saldo: "-0.5"})
			c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "20:00=pendente")
		})
	}
}

// RF-05: vale a hora do fato, em qualquer ordem de chegada.
func TestRecusaPosterior(t *testing.T) {
	for _, resultado := range []string{Recusada, NaoDada} {
		for _, dadaPrimeiro := range []bool{true, false} {
			for _, caso := range []struct {
				nome      string
				recusa    time.Time
				conflitos int
			}{
				{"posterior", em(0, 8, 30), 1},
				{"mesma hora", em(0, 8, 10), 0},
				{"anterior", em(0, 8, 0), 0},
			} {
				nome := resultado + " " + caso.nome + ", a recusa chega antes"
				if dadaPrimeiro {
					nome = resultado + " " + caso.nome + ", a dada chega antes"
				}
				t.Run(nome, func(t *testing.T) {
					c, p := cenarioOral(t)
					c.plantao(t, 2)
					// A hora vem com precisão maior que a do banco.
					dada := envio(p, Dada, em(0, 8, 10).Add(300*time.Nanosecond))
					recusa := envio(p, resultado, caso.recusa.Add(600*time.Nanosecond))
					if dadaPrimeiro {
						c.registrar(t, c.cuidadora(0), dada)
						c.registrar(t, c.cuidadora(1), recusa)
					} else {
						c.registrar(t, c.cuidadora(1), recusa)
						// A dada é a dose válida, então o conflito fica na recusa.
						if r := c.registrar(t, c.cuidadora(0), dada); r.ConflitoCom != nil {
							t.Errorf("dada = %+v", r)
						}
					}
					c.conferirTotais(t, totais{registros: 2, conflitos: caso.conflitos, baixas: 1, avisos: 2 * caso.conflitos, saldo: "-0.5"})
					if caso.conflitos == 1 {
						c.exigirConflito(t, recusa.ID, dada.ID)
					}
				})
			}
		}
	}
}

// O relato anulado não entra em conflito com ninguém.
func TestAnuladaNaoConflita(t *testing.T) {
	c, p := cenarioOral(t)
	c.anular(t, c.registrar(t, c.cuidadora(0), envio(p, Dada, em(0, 8, 0))).Registro)
	c.anular(t, c.registrar(t, c.cuidadora(0), envio(p, Recusada, em(0, 9, 0))).Registro)
	if r := c.registrar(t, c.cuidadora(1), envio(p, Dada, em(0, 8, 10))); r.ConflitoCom != nil {
		t.Errorf("resultado = %+v", r)
	}
	c.conferirTotais(t, totais{registros: 3, baixas: 2, saldo: "-1"})
}

// A recusa que já teve conflito guarda só o primeiro. A dose entra, e o aviso sai.
func TestRecusaJaTeveConflito(t *testing.T) {
	c, p := cenarioOral(t)
	primeira, recusa := envio(p, Dada, em(0, 8, 0)), envio(p, Recusada, em(0, 9, 0))
	c.registrar(t, c.cuidadora(0), primeira)
	c.registrar(t, c.cuidadora(1), recusa)
	c.anular(t, primeira.ID)
	c.registrar(t, c.cuidadora(2), envio(p, Dada, em(0, 8, 10)))
	c.exigirConflito(t, recusa.ID, primeira.ID)
	c.conferirTotais(t, totais{registros: 3, conflitos: 1, baixas: 2, avisos: 2, saldo: "-1"})
}

func TestRecusaSemMotivo(t *testing.T) {
	c, p := cenarioOral(t)
	for _, resultado := range []string{Recusada, NaoDada} {
		for _, motivo := range []string{"", " \n", "a\x00", strings.Repeat("á", 501)} {
			e := envio(p, resultado, em(0, 8, 0))
			e.Motivo = motivo
			c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "motivo")
		}
	}
	dada := envio(p, Dada, em(0, 8, 0))
	dada.Motivo = "Dose dada não tem motivo"
	c.recusar(t, c.cuidadora(0), dada, 422, "entrada_invalida", "motivo")
}

func TestHorarioInexistente(t *testing.T) {
	c, p := cenarioOral(t)
	for _, prevista := range []time.Time{em(0, 8, 1), em(0, 8, 0).Add(time.Nanosecond), em(-1, 8, 0)} {
		e := envio(p, Dada, em(0, 8, 0))
		e.PrevistaPara = &prevista
		c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "prevista_para")
	}
	e := envio(p, Dada, em(0, 8, 0))
	e.PrevistaPara = nil
	c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "prevista_para")
}

func TestHoraNoFuturo(t *testing.T) { // RF-03
	c, p := cenarioOral(t)
	c.recusar(t, c.cuidadora(0), envio(p, Dada, em(0, 12, 6)), 422, "entrada_invalida", "ocorrido_em")
	c.recusar(t, c.cuidadora(0), envio(p, Dada, time.Time{}), 422, "entrada_invalida", "ocorrido_em")
	c.recusar(t, c.cuidadora(0), envio(p, Dada, time.Unix(0, 0)), 422, "entrada_invalida", "ocorrido_em")
	c.registrar(t, c.cuidadora(0), envio(p, Dada, em(0, 12, 5)))
}

func TestQuantidadeDaPrescricao(t *testing.T) {
	c, p := cenarioOral(t)
	outra, igual := decimal.RequireFromString("1"), decimal.RequireFromString("0.500")
	for _, resultado := range []string{Dada, Recusada} {
		e := envio(p, resultado, em(0, 8, 0))
		e.Quantidade = &outra
		c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "quantidade")
	}
	e := envio(p, Dada, em(0, 8, 0))
	e.Quantidade = &igual
	c.registrar(t, c.cuidadora(0), e)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
}

func TestCampoInvalido(t *testing.T) {
	c, p := cenarioOral(t)
	for _, caso := range []struct {
		campo   string
		alterar func(*Entrada)
	}{
		{"id", func(e *Entrada) { e.ID = uuid.Nil }},
		{"prescricao_id", func(e *Entrada) { e.Prescricao = uuid.Nil }},
		{"resultado", func(e *Entrada) { e.Resultado = "pendente" }},
		{"local_aplicacao", func(e *Entrada) { e.Local = strings.Repeat("a", 101) }},
		{"texto", func(e *Entrada) { e.Texto = strings.Repeat("a", 2001) }},
		{"texto", func(e *Entrada) { e.Texto = "a\x00" }},
		{"origem", func(e *Entrada) { e.Origem = "" }},
		{"confirmacoes", func(e *Entrada) { e.Confirmacoes = []string{"outra"} }},
		{"confirmacoes", func(e *Entrada) { e.Confirmacoes = []string{ConferirAntes, ConferirAntes} }},
	} {
		e := envio(p, Dada, em(0, 8, 0))
		caso.alterar(&e)
		err := e.validar(em(0, 12, 0))
		if err == nil {
			t.Errorf("%s: aceitou %+v", caso.campo, e)
			continue
		}
		conferirFalha(t, err, 422, "entrada_invalida", caso.campo)
	}
	invalida := envio(p, Dada, em(0, 8, 0))
	invalida.Origem = "outra"
	c.recusar(t, c.cuidadora(0), invalida, 422, "entrada_invalida", "origem")
}

func TestPrescricaoAlheia(t *testing.T) { // RF-02
	c, _ := cenarioOral(t)
	outra := cenario{FamiliaFicticia: testebanco.Familia(t, c.pool), pool: c.pool}
	outra.recusar(t, outra.cuidadora(0), envio(c.fixa(t, 0, nil, "08:00"), Dada, em(0, 8, 0)), 404, "nao_encontrado", "")
	c.recusar(t, c.cuidadora(0), envio(uuid.New(), Dada, em(0, 8, 0)), 404, "nao_encontrado", "")
}

func TestInjetavelRecusadaSemLocal(t *testing.T) { // RF-37
	c := novoCenario(t)
	c.registrar(t, c.cuidadora(0), envio(c.fixa(t, 0, nil, "08:00"), Recusada, em(0, 8, 0)))
}

// RF-32: na hora, a tela já mostra a prescrição nova.
func TestEncerradaNaHora(t *testing.T) {
	c, p := cenarioOral(t)
	c.comecarAgora(t, p, c.fixa(t, 0, nil, "09:00"), em(0, 8, 30))
	for _, resultado := range []string{Dada, Recusada} {
		c.recusar(t, c.cuidadora(0), envio(p, resultado, em(0, 8, 0)), 422, "entrada_invalida", "prescricao_id")
	}
}

// A dose antiga pode ter sido anulada entre o 409 e a confirmação.
func TestConfirmacaoAMais(t *testing.T) {
	c, p := cenarioOral(t)
	e := envio(p, Dada, em(0, 8, 0))
	e.Confirmacoes = []string{ConferirAntes}
	c.registrar(t, c.cuidadora(0), e)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
}

// A fila entrega a dose comum como o envio na hora.
func TestPelaFila(t *testing.T) {
	c, p := cenarioOral(t)
	e := envio(p, Dada, em(0, 8, 0))
	e.Origem = Fila
	c.registrar(t, c.cuidadora(0), e)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
}

// RF-32: a dose que esperou a trava foi gravada depois de quem a segurava.
func TestGravadoDepoisDaTrava(t *testing.T) {
	c, p := cenarioOral(t)
	tx := c.segurarRemedio(t)
	e := envio(p, Dada, em(0, 8, 0))
	var erro error
	var espera sync.WaitGroup
	espera.Go(func() { _, erro = Registrar(t.Context(), c.pool, c.cuidadora(0), e, em(0, 12, 0)) })
	esperarParadas(t, tx, 1)
	var troca time.Time
	if err := tx.QueryRow(t.Context(), `SELECT clock_timestamp()`).Scan(&troca); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	if erro != nil {
		t.Fatal(erro)
	}
	if g := c.doDia(t, 0, em(0, 12, 0))[0].Relatos[0].Registro.GravadoEm; !g.After(troca) {
		t.Errorf("gravado em %v, antes da troca em %v", g, troca)
	}
}

// RF-32: a prescrição encerrada durante a espera é lida de novo depois da trava.
func TestTrocaDuranteAEspera(t *testing.T) {
	c, p := cenarioOral(t)
	tx := c.segurarRemedio(t)
	var erro error
	var espera sync.WaitGroup
	espera.Go(func() {
		_, erro = Registrar(t.Context(), c.pool, c.cuidadora(0), envio(p, Dada, em(0, 8, 0)), em(0, 12, 0))
	})
	esperarParadas(t, tx, 1)
	if _, err := tx.Exec(t.Context(), `UPDATE prescricoes SET encerrada_em = $2 WHERE id = $1`, p, em(0, 8, 30)); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	if erro == nil {
		t.Fatal("gravou dose de prescrição encerrada")
	}
	conferirFalha(t, erro, 422, "entrada_invalida", "prescricao_id")
	c.conferirTotais(t, totais{saldo: "0"})
}

// RF-20: quem deu a dose afirma que foi outra. Baixa na hora, sem conflito aberto.
func TestAfirmaDoseAMais(t *testing.T) {
	c, p := cenarioOral(t)
	primeira, segunda := envio(p, Dada, em(0, 8, 0)), envio(p, Dada, em(0, 8, 5))
	c.registrar(t, c.cuidadora(0), primeira)
	segunda.AMaisDe = []uuid.UUID{primeira.ID}
	for range 2 { // O envio repetido não baixa de novo (RF-07).
		c.registrar(t, c.cuidadora(1), segunda)
	}
	c.exigirConflito(t, segunda.ID, primeira.ID)
	// O terceiro registro é a ocorrência.
	c.conferirTotais(t, totais{registros: 3, conflitos: 1, baixas: 2, avisos: 0, saldo: "-1"})
	var resolucao string
	var por uuid.UUID
	var ocorrencias, avisos int
	err := c.pool.QueryRow(t.Context(), `SELECT conflito_resolucao, conflito_resolvido_por,
			(SELECT count(*) FROM registros WHERE tipo = 'ocorrencia' AND importante AND autor_id = $2),
			(SELECT count(*) FROM notificacoes WHERE tipo = 'ocorrencia_importante' AND destinatario_id = $3)
		FROM registros WHERE id = $1`, segunda.ID, c.Cuidadoras[1], c.Responsavel).Scan(&resolucao, &por, &ocorrencias, &avisos)
	if err != nil {
		t.Fatal(err)
	}
	if resolucao != DoseAMais || por != c.Cuidadoras[1] || ocorrencias != 1 || avisos != 1 {
		t.Errorf("resolução %q por %s, %d ocorrências, %d avisos", resolucao, por, ocorrencias, avisos)
	}
}

// A afirmação vale só diante da dose que a pessoa viu.
func TestAfirmaSemADoseVista(t *testing.T) {
	c, p := cenarioOral(t)
	vista, outra, minha := envio(p, Dada, em(0, 8, 0)), envio(p, Dada, em(0, 8, 2)), envio(p, Dada, em(0, 8, 5))
	c.registrar(t, c.cuidadora(0), vista)
	c.anular(t, vista.ID)
	minha.AMaisDe, minha.Origem = []uuid.UUID{vista.ID}, Fila
	c.registrar(t, c.cuidadora(2), outra)
	c.registrar(t, c.cuidadora(1), minha)
	c.exigirConflito(t, minha.ID, outra.ID)
	if n := c.contar(t); n.avisos == 0 || n.registros != 3 {
		t.Errorf("a equipe tem de conferir: %+v", n)
	}

	// Sem outra dose dada, a afirmação não sobra: é a dose comum.
	c, p = cenarioOral(t)
	sozinha := envio(p, Dada, em(0, 8, 5))
	sozinha.AMaisDe = []uuid.UUID{vista.ID}
	c.registrar(t, c.cuidadora(0), sozinha)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-0.5"})
}

func TestAMaisSoEmDoseDada(t *testing.T) {
	c, p := cenarioOral(t)
	recusa := envio(p, Recusada, em(0, 8, 5))
	recusa.AMaisDe = []uuid.UUID{recusa.ID}
	c.recusar(t, c.cuidadora(0), recusa, http.StatusUnprocessableEntity, "entrada_invalida", "a_mais_de")
}

// Duas pessoas contam a mesma dose extra. A segunda não viu o relato da primeira: a equipe confere.
func TestMesmaDoseAMaisContadaDuasVezes(t *testing.T) {
	c, p := cenarioOral(t)
	primeira, extra := envio(p, Dada, em(0, 8, 0)), envio(p, Dada, em(0, 8, 5))
	repetida, terceira := envio(p, Dada, em(0, 8, 5)), envio(p, Dada, em(0, 8, 10))
	c.registrar(t, c.cuidadora(0), primeira)
	extra.AMaisDe, repetida.AMaisDe = []uuid.UUID{primeira.ID}, []uuid.UUID{primeira.ID}
	c.registrar(t, c.cuidadora(1), extra)
	c.registrar(t, c.cuidadora(2), repetida)
	if n := c.contar(t); n.baixas != 2 || n.saldo != "-1" || n.avisos == 0 {
		t.Fatalf("a repetida não baixa e pede conferência: %+v", n)
	}

	// Quem viu as três e deu a quarta responde na hora, mesmo com a original anulada.
	c.executar(t, "UPDATE registros SET conflito_resolucao = 'dose_a_mais', conflito_resolvido_por = autor_id, conflito_resolvido_em = now() WHERE id = $1", repetida.ID)
	c.anular(t, primeira.ID)
	terceira.AMaisDe = []uuid.UUID{extra.ID, repetida.ID}
	c.registrar(t, c.cuidadora(0), terceira)
	var resolucao *string
	if err := c.pool.QueryRow(t.Context(), "SELECT conflito_resolucao FROM registros WHERE id = $1", terceira.ID).Scan(&resolucao); err != nil {
		t.Fatal(err)
	}
	if resolucao == nil || *resolucao != DoseAMais {
		t.Errorf("resolução = %v", resolucao)
	}
}
