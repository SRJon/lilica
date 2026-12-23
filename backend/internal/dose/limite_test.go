package dose

import (
	"bytes"
	"log/slog"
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

	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/web"
)

// cenarioAvulso tem uma prescrição só se necessário: intervalo de 6 horas, 4 por dia.
func cenarioAvulso(t *testing.T) (cenario, uuid.UUID) {
	t.Helper()
	c := novoCenario(t)
	c.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, c.remedio)
	return c, c.seNecessario(t, 0)
}

func (c cenario) variavel(t *testing.T) uuid.UUID {
	t.Helper()
	id := uuid.New()
	c.executar(t, `INSERT INTO prescricoes (id, paciente_id, remedio_id, serie_id, tipo, horarios, inicio, referencia_dia, autor_id)
		VALUES ($1, $2, $3, $1, 'variavel', '{08:00}', $4, 20, $5)`, id, c.Paciente, c.remedio, data(0), c.Responsavel)
	return id
}

func avulsa(prescricao uuid.UUID, ocorrido time.Time) Entrada {
	e := envio(prescricao, Dada, ocorrido)
	e.PrevistaPara = nil
	return e
}

func confirmada(e Entrada) Entrada {
	e.Confirmacoes = []string{ForaDoLimite}
	return e
}

func pelaFila(e Entrada) Entrada {
	e.Origem = Fila
	return e
}

func comQuantidade(e Entrada, q string) Entrada {
	d := decimal.RequireFromString(q)
	e.Quantidade = &d
	return e
}

func (c cenario) marcada(t *testing.T, registro uuid.UUID) (fora bool) {
	t.Helper()
	if err := c.pool.QueryRow(t.Context(), `SELECT fora_do_limite FROM registros WHERE id = $1`, registro).Scan(&fora); err != nil {
		t.Fatal(err)
	}
	return fora
}

// exigirAvisados compara quem recebe o aviso de dose fora do limite deste registro.
func (c cenario) exigirAvisados(t *testing.T, registro uuid.UUID, esperados ...uuid.UUID) {
	t.Helper()
	c.exigirAviso(t, push.TipoDoseForaDoLimite, registro, esperados...)
}

func (c cenario) exigirAviso(t *testing.T, tipo push.Tipo, registro uuid.UUID, esperados ...uuid.UUID) {
	t.Helper()
	linhas, err := c.pool.Query(t.Context(),
		`SELECT destinatario_id FROM notificacoes WHERE tipo = $1 AND chave LIKE '%:' || $2`, string(tipo), registro.String())
	if err != nil {
		t.Fatal(err)
	}
	avisados, err := pgx.CollectRows(linhas, pgx.RowTo[uuid.UUID])
	if err != nil {
		t.Fatal(err)
	}
	if len(avisados) != len(esperados) || slices.ContainsFunc(esperados, func(u uuid.UUID) bool { return !slices.Contains(avisados, u) }) {
		t.Fatalf("avisados = %v, esperado %v", avisados, esperados)
	}
}

// exigirDentro grava pela segunda cuidadora, sem marca e sem aviso.
func (c cenario) exigirDentro(t *testing.T, e Entrada) {
	t.Helper()
	c.registrar(t, c.cuidadora(1), e)
	if c.marcada(t, e.ID) {
		t.Fatal("marcou a dose dentro do limite")
	}
	c.exigirAvisados(t, e.ID)
}

// RF-22
func TestForaSemConfirmar(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 1, 0), autor: c.Cuidadoras[1]})
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 8, 5)})
	c.recusar(t, c.cuidadora(1), avulsa(p, em(0, 11, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 8h05, por Cuidadora Um.")
	c.recusar(t, c.membro(), avulsa(p, em(0, 11, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 8h05, por Cuidadora Um.")
}

// O nome e a hora vão na resposta, e nunca no log nem no texto do erro.
func TestDetalheForaDoLog(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 8, 5)})
	var saida bytes.Buffer
	anterior := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&saida, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(anterior) })
	_, err := Registrar(t.Context(), c.pool, c.cuidadora(1), avulsa(p, em(0, 11, 0)), em(0, 12, 0))
	if err == nil || err.Error() != "fora_do_limite" {
		t.Fatalf("erro = %v", err)
	}
	w := httptest.NewRecorder()
	web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).
		ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/", nil))
	if !strings.Contains(w.Body.String(), "Cuidadora Um") {
		t.Errorf("resposta sem o autor: %s", w.Body)
	}
	if strings.Contains(saida.String(), "Cuidadora") || strings.Contains(saida.String(), "8h05") {
		t.Errorf("log com o detalhe: %s", saida.String())
	}
}

// RF-22
func TestForaConfirmada(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.plantao(t, 2)
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 8, 0)})
	e := confirmada(avulsa(p, em(0, 11, 0)))
	if r := c.registrar(t, c.cuidadora(1), e); !r.Novo || r.ConflitoCom != nil {
		t.Errorf("resultado = %+v", r)
	}
	if !c.marcada(t, e.ID) {
		t.Error("não marcou")
	}
	c.exigirAvisados(t, e.ID, c.Responsavel)
	esperado := totais{registros: 2, baixas: 1, saldo: "-2"}
	c.conferirTotais(t, esperado)
	// RF-07: a repetição não baixa nem avisa de novo.
	if r := c.registrar(t, c.cuidadora(1), e); r.Novo {
		t.Errorf("repetição = %+v", r)
	}
	c.conferirTotais(t, esperado)
	c.exigirAvisados(t, e.ID, c.Responsavel)
}

// RF-31
func TestFilaForaDoLimite(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.plantao(t, 2)
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 8, 0)})
	e := pelaFila(avulsa(p, em(0, 11, 0)))
	c.registrar(t, c.cuidadora(1), e)
	if !c.marcada(t, e.ID) {
		t.Error("não marcou")
	}
	c.exigirAvisados(t, e.ID, c.Responsavel, c.Cuidadoras[2])
	c.conferirTotais(t, totais{registros: 2, baixas: 1, saldo: "-2"})
}

func TestDentroDoLimite(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.exigirDentro(t, avulsa(p, em(0, 0, 0)))
	c.exigirDentro(t, pelaFila(avulsa(p, em(0, 6, 0)))) // o intervalo exato já vale
	c.exigirDentro(t, confirmada(avulsa(p, em(0, 12, 0))))
	c.conferirTotais(t, totais{registros: 3, baixas: 3, saldo: "-6"})
}

// A dose da noite anterior e a que vem depois do fato também contam para o intervalo.
func TestIntervaloForaDoDia(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.executar(t, `UPDATE prescricoes SET inicio = $2 WHERE id = $1`, p, data(-2))
	c.relatar(t, relato{prescricao: p, ocorrido: em(-1, 22, 0)})
	c.recusar(t, c.cuidadora(1), avulsa(p, em(0, 3, 0)), 409, "fora_do_limite", "Última dose em 01/03 às 22h00, por Cuidadora Um.")
	c.exigirDentro(t, avulsa(p, em(0, 4, 0)))
	// Relato atrasado de 21h da véspera anterior às 22h, com a dose de hoje como última.
	c.recusar(t, c.cuidadora(1), avulsa(p, em(-1, 21, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 4h00, por Cuidadora Dois.")
}

// O relato atrasado fere o intervalo só com uma dose do dia seguinte.
func TestDoseDoDiaSeguinte(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.executar(t, `UPDATE prescricoes SET inicio = $2 WHERE id = $1`, p, data(-1))
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 2, 0)})
	c.recusar(t, c.cuidadora(1), avulsa(p, em(-1, 23, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 2h00, por Cuidadora Um.")
}

// O máximo conta o dia do paciente, e não o de UTC: 22h em São Paulo já é amanhã em UTC.
func TestMaximoDoDia(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.executar(t, `UPDATE prescricoes SET inicio = $2, intervalo_minimo_min = 60, maximo_dia = 2 WHERE id = $1`, p, data(-1))
	c.relatar(t, relato{prescricao: p, ocorrido: em(-1, 22, 0)})
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 1, 0)})
	c.exigirDentro(t, avulsa(p, em(0, 5, 0)))
	c.recusar(t, c.cuidadora(1), avulsa(p, em(0, 11, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 5h00, por Cuidadora Dois.")
}

// O limite é do remédio: a troca de prescrição não esconde a dose recente.
func TestLimiteDoRemedioInteiro(t *testing.T) {
	c, antiga := cenarioAvulso(t)
	nova, horario := c.seNecessario(t, 0), c.fixa(t, 0, nil, "10:00")
	c.relatar(t, relato{prescricao: antiga, ocorrido: em(0, 1, 0)})
	c.recusar(t, c.cuidadora(1), avulsa(nova, em(0, 4, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 1h00, por Cuidadora Um.")
	c.relatar(t, relato{prescricao: horario, prevista: em(0, 10, 0), ocorrido: em(0, 10, 0)})
	c.recusar(t, c.cuidadora(1), avulsa(nova, em(0, 11, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 10h00, por Cuidadora Um.")
}

// Dose anulada, dose recusada e dose de outro remédio não contam.
func TestNaoContaNoLimite(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.anular(t, c.relatar(t, relato{prescricao: p, ocorrido: em(0, 10, 0)}))
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 10, 0), resultado: Recusada})
	outro := c
	outro.remedio = uuid.New()
	c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
		VALUES ($1, $2, 'Outro fictício', 'ml', 'oral', 30, false, 10)`, outro.remedio, c.Paciente)
	c.relatar(t, relato{prescricao: outro.seNecessario(t, 0), ocorrido: em(0, 10, 0)})
	c.exigirDentro(t, avulsa(p, em(0, 11, 0)))
}

// A dose em conflito ainda aberto conta: escondê-la causaria outra.
func TestConflitoContaNoLimite(t *testing.T) {
	c, p := cenarioAvulso(t)
	horario := c.fixa(t, 0, nil, "01:00")
	valida := c.relatar(t, relato{prescricao: horario, prevista: em(0, 1, 0), ocorrido: em(0, 1, 0)})
	c.relatar(t, relato{prescricao: horario, prevista: em(0, 1, 0), ocorrido: em(0, 8, 0), conflito: &valida})
	c.recusar(t, c.cuidadora(1), avulsa(p, em(0, 11, 0)), 409, "fora_do_limite", "Última dose em 02/03 às 8h00, por Cuidadora Um.")
}

// Quem não deu a dose não fere limite nenhum.
func TestAvulsaRecusada(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.relatar(t, relato{prescricao: p, ocorrido: em(0, 10, 0)})
	e := envio(p, Recusada, em(0, 11, 0))
	e.PrevistaPara = nil
	c.exigirDentro(t, e)
	c.conferirTotais(t, totais{registros: 2, saldo: "0"})
}

// duasAoMesmoTempo envia duas doses que esperam a mesma trava, por prescrições
// diferentes do mesmo remédio.
func duasAoMesmoTempo(t *testing.T, c cenario, envios [2]Entrada) (erros [2]error) {
	t.Helper()
	tx := c.segurarRemedio(t)
	var espera sync.WaitGroup
	for i := range envios {
		espera.Go(func() { _, erros[i] = Registrar(t.Context(), c.pool, c.cuidadora(i), envios[i], em(0, 12, 0)) })
	}
	esperarParadas(t, tx, 2)
	if err := tx.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	espera.Wait()
	return erros
}

// RF-22: a segunda dose vê a primeira.
func TestDuasAvulsasAoMesmoTempo(t *testing.T) {
	t.Run("na hora", func(t *testing.T) {
		c, p := cenarioAvulso(t)
		erros := duasAoMesmoTempo(t, c, [2]Entrada{avulsa(p, em(0, 8, 0)), avulsa(c.seNecessario(t, 0), em(0, 8, 0))})
		if (erros[0] == nil) == (erros[1] == nil) {
			t.Fatalf("erros = %v", erros)
		}
		recusada, autor := erros[0], "Cuidadora Dois"
		if recusada == nil {
			recusada, autor = erros[1], "Cuidadora Um"
		}
		conferirFalha(t, recusada, 409, "fora_do_limite", "Última dose em 02/03 às 8h00, por "+autor+".")
		c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-2"})
	})
	t.Run("pela fila", func(t *testing.T) {
		c, p := cenarioAvulso(t)
		envios := [2]Entrada{pelaFila(avulsa(p, em(0, 8, 0))), pelaFila(avulsa(p, em(0, 8, 0)))}
		if erros := duasAoMesmoTempo(t, c, envios); erros[0] != nil || erros[1] != nil {
			t.Fatal(erros)
		}
		if c.marcada(t, envios[0].ID) == c.marcada(t, envios[1].ID) {
			t.Error("só a segunda fica marcada")
		}
		c.conferirTotais(t, totais{registros: 2, baixas: 2, saldo: "-4"})
	})
}

func TestAvulsaComHorario(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.recusar(t, c.cuidadora(0), envio(p, Dada, em(0, 8, 0)), 422, "entrada_invalida", "prevista_para")
}

func TestAvulsaForaDaVigencia(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.recusar(t, c.cuidadora(0), avulsa(p, em(-1, 23, 59)), 422, "entrada_invalida", "ocorrido_em")
	c.executar(t, `UPDATE prescricoes SET inicio = $2, fim = $2 WHERE id = $1`, p, data(-1))
	c.recusar(t, c.cuidadora(0), avulsa(p, em(0, 0, 0)), 422, "entrada_invalida", "ocorrido_em")
	c.exigirDentro(t, avulsa(p, em(-1, 23, 59))) // o último dia ainda vale
}

func TestAvulsaComOutraQuantidade(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.recusar(t, c.cuidadora(0), comQuantidade(avulsa(p, em(0, 8, 0)), "3"), 422, "entrada_invalida", "quantidade")
	c.registrar(t, c.cuidadora(0), comQuantidade(avulsa(p, em(0, 8, 0)), "2.0"))
}

// A só se necessário confirma o limite, e a com horário confirma a conferência.
func TestConfirmacaoDeOutroTipo(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.recusar(t, c.cuidadora(0), confirmada(envio(c.fixa(t, 0, nil, "08:00"), Dada, em(0, 8, 0))), 422, "entrada_invalida", "confirmacoes")
	e := avulsa(p, em(0, 8, 0))
	e.Confirmacoes = []string{ForaDoLimite, ConferirAntes}
	c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "confirmacoes")
}

// O horário nulo escaparia do índice que impede a baixa dupla.
func TestComHorarioSemPrevista(t *testing.T) {
	c, fixa := cenarioOral(t)
	c.recusar(t, c.cuidadora(0), avulsa(fixa, em(0, 8, 0)), 422, "entrada_invalida", "prevista_para")
	c.recusar(t, c.cuidadora(0), comQuantidade(avulsa(c.variavel(t), em(0, 8, 0)), "12"), 422, "entrada_invalida", "prevista_para")
}

// Marcar hoje a dose de outro dia a esconderia quando o dia chegasse.
func TestAdiantada(t *testing.T) {
	c, p := cenarioOral(t)
	amanha := em(1, 8, 0)
	for _, resultado := range []string{Dada, Recusada} {
		e := envio(p, resultado, em(0, 19, 59))
		e.PrevistaPara = &amanha
		_, err := Registrar(t.Context(), c.pool, c.cuidadora(0), e, em(0, 21, 0))
		if err == nil {
			t.Fatalf("%s: aceitou a dose de amanhã", resultado)
		}
		conferirFalha(t, err, 422, "entrada_invalida", "prevista_para")
	}
	c.conferirTotais(t, totais{saldo: "0"})
	e := envio(p, Dada, em(0, 20, 0)) // 12 horas exatas
	e.PrevistaPara = &amanha
	if _, err := Registrar(t.Context(), c.pool, c.cuidadora(0), e, em(0, 21, 0)); err != nil {
		t.Fatal(err)
	}
}

// RF-36. O nome do campo é tudo que a falha diz: nenhum valor é sugerido.
func TestVariavelDadaSemQuantidade(t *testing.T) {
	c, _ := cenarioOral(t)
	p := c.variavel(t)
	c.recusar(t, c.cuidadora(0), envio(p, Dada, em(0, 8, 0)), 422, "entrada_invalida", "quantidade")
	for _, q := range []string{"0", "-1", "0.0004", "12.0001", "1000000000"} {
		c.recusar(t, c.cuidadora(0), comQuantidade(envio(p, Dada, em(0, 8, 0)), q), 422, "entrada_invalida", "quantidade")
	}
	c.recusar(t, c.cuidadora(0), comQuantidade(envio(p, Recusada, em(0, 8, 0)), "12"), 422, "entrada_invalida", "quantidade")
	c.registrar(t, c.cuidadora(0), envio(p, Recusada, em(0, 8, 0)))
	c.conferirTotais(t, totais{registros: 1, saldo: "0"})
}

// RF-36: a referência do dia é 20.
func TestVariavelBaixaAplicada(t *testing.T) {
	c, _ := cenarioOral(t)
	p := c.variavel(t)
	e := comQuantidade(envio(p, Dada, em(0, 8, 0)), "12")
	c.registrar(t, c.cuidadora(0), e)
	c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: "-12"})
	var gravada decimal.Decimal
	if err := c.pool.QueryRow(t.Context(), `SELECT quantidade FROM registros WHERE id = $1`, e.ID).Scan(&gravada); err != nil {
		t.Fatal(err)
	}
	if !gravada.Equal(decimal.NewFromInt(12)) {
		t.Errorf("quantidade gravada = %s", gravada)
	}
	// A quantidade corrigida com o mesmo id não está gravada, e 200 diria que está.
	c.recusar(t, c.cuidadora(0), comQuantidade(e, "14"), 409, "id_em_uso", "")
	if r := c.registrar(t, c.cuidadora(0), comQuantidade(e, "12.0")); r.Novo {
		t.Errorf("repetição = %+v", r)
	}
	// RF-05: o segundo relato, com outra quantidade, não baixa.
	if r := c.registrar(t, c.cuidadora(1), comQuantidade(envio(p, Dada, em(0, 8, 5)), "14")); r.ConflitoCom == nil {
		t.Error("sem conflito")
	}
	c.conferirTotais(t, totais{registros: 2, conflitos: 1, baixas: 1, avisos: 1, saldo: "-12"})
}

// RF-37
func TestInjetavelSemLocal(t *testing.T) {
	c := novoCenario(t)
	fixa, seNecessario := c.fixa(t, 0, nil, "08:00"), c.seNecessario(t, 0)
	for _, local := range []string{"", " \n"} {
		for _, e := range []Entrada{envio(fixa, Dada, em(0, 8, 0)), avulsa(seNecessario, em(0, 8, 0))} {
			e.Local = local
			c.recusar(t, c.cuidadora(0), e, 422, "entrada_invalida", "local_aplicacao")
		}
	}
	e := envio(fixa, Dada, em(0, 8, 0))
	e.Local = "Abdômen, lado esquerdo"
	c.registrar(t, c.cuidadora(0), e)
	if d := c.doDia(t, 0, em(0, 12, 0))[0]; d.UltimoLocal == nil || d.UltimoLocal.Local != e.Local {
		t.Errorf("último local = %+v", d.UltimoLocal)
	}
}

// RF-21: o mínimo é de 3 doses de 2.
func TestAbreReposicao(t *testing.T) {
	c, p := cenarioAvulso(t)
	c.executar(t, `UPDATE remedios SET saldo_minimo_doses = 3 WHERE id = $1`, c.remedio)
	c.executar(t, `INSERT INTO movimentos_estoque (id, paciente_id, remedio_id, quantidade, motivo, ocorrido_em, autor_id)
		VALUES ($1, $2, $3, 10, 'entrada', $4, $5)`, uuid.New(), c.Paciente, c.remedio, em(-1, 8, 0), c.Responsavel)
	abertas := func() (n int) {
		if err := c.pool.QueryRow(t.Context(), `SELECT count(*) FROM reposicoes WHERE remedio_id = $1`, c.remedio).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	c.registrar(t, c.cuidadora(0), avulsa(p, em(0, 1, 0)))
	if n := abertas(); n != 0 {
		t.Fatalf("saldo 8, reposições = %d", n)
	}
	c.registrar(t, c.cuidadora(0), avulsa(p, em(0, 8, 0)))
	if n := abertas(); n != 1 {
		t.Fatalf("saldo 6, reposições = %d", n)
	}
}
