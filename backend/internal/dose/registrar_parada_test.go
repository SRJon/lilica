package dose

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/testebanco"
	"github.com/SRJon/lilica/backend/internal/web"
)

// cenarioDeParada tem um remédio oral às 8h e às 20h desde o dia -3, e a cuidadora 2 de plantão.
func cenarioDeParada(t *testing.T, pool *pgxpool.Pool) (cenario, uuid.UUID) {
	t.Helper()
	c := cenarioEm(t, pool)
	c.executar(t, `UPDATE remedios SET via = 'oral' WHERE id = $1`, c.remedio)
	c.plantao(t, 2)
	return c, c.antiga(t, "08:00", "20:00")
}

// exigirMarca cobra a marca e quem recebe o aviso. Sem avisados, a dose entra sem marca.
func (c cenario) exigirMarca(t *testing.T, registro uuid.UUID, avisados ...uuid.UUID) {
	t.Helper()
	if fora := c.marcada(t, registro); fora != (len(avisados) > 0) {
		t.Fatalf("fora_do_limite = %t, com %d avisados esperados", fora, len(avisados))
	}
	c.exigirAvisados(t, registro, avisados...)
}

// trocarEParar troca a antiga às 9h com `comecar_agora` e para o remédio às 10h.
func (c cenario) trocarEParar(t *testing.T, antiga uuid.UUID) {
	t.Helper()
	nova := c.criada(t, c.fixa(t, 0, nil, "21:00"), em(0, 9, 0))
	c.comecarAgora(t, antiga, nova, em(0, 9, 0))
	c.parar(t, em(0, 10, 0))
}

func frase(hora string) string {
	return "Este remédio parou de ser usado às " + hora + ", por Responsável Fictício."
}

var umaBaixa = totais{registros: 1, baixas: 1, saldo: "-0.5"}

func TestFilaAntesDaParada(t *testing.T) { // RF-42
	pool := testebanco.Novo(t)
	for _, ocorrido := range []time.Time{em(0, 8, 5), em(0, 10, 0).Add(-time.Microsecond)} {
		c, p := cenarioDeParada(t, pool)
		c.parar(t, em(0, 10, 0))
		e := pelaFila(envio(p, Dada, ocorrido))
		c.registrar(t, c.cuidadora(0), e)
		if r := c.registrar(t, c.cuidadora(0), e); r.Novo {
			t.Errorf("reenvio = %+v", r)
		}
		c.conferirTotais(t, umaBaixa)
		c.exigirMarca(t, e.ID)
		c.exigirConferencia(t, e.ID) // parado, não há pendente para conferir
	}
}

func TestFilaDepoisDaParada(t *testing.T) { // RF-42
	pool := testebanco.Novo(t)
	for nome, caso := range map[string]struct{ prevista, ocorrido time.Time }{
		"hora igual":              {em(0, 8, 0), em(0, 10, 0)},
		"hora posterior":          {em(0, 8, 0), em(0, 10, 30)},
		"prevista para amanhã":    {em(1, 8, 0), em(1, 8, 5)},
		"prevista dias depois":    {em(4, 20, 0), em(4, 20, 5)},
		"de amanhã, adiantada":    {em(1, 8, 0), em(0, 21, 0)},
		"de ontem, dada só agora": {em(-1, 20, 0), em(0, 10, 30)},
	} {
		t.Run(nome, func(t *testing.T) {
			c, p := cenarioDeParada(t, pool)
			c.parar(t, em(0, 10, 0))
			e := pelaFila(doseEm(p, caso.prevista, caso.ocorrido))
			c.registrarEm(t, c.cuidadora(0), e, em(5, 12, 0))
			if r, err := Registrar(t.Context(), c.pool, c.cuidadora(0), e, em(5, 12, 0)); err != nil || r.Novo {
				t.Errorf("reenvio = %+v, erro %v", r, err)
			}
			c.conferirTotais(t, umaBaixa)
			c.exigirMarca(t, e.ID, c.Responsavel, c.Cuidadoras[2])
		})
	}
	t.Run("trocada antes da parada", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.trocarEParar(t, p)
		antes, depois := pelaFila(envio(p, Dada, em(0, 8, 5))), pelaFila(doseEm(p, em(1, 8, 0), em(1, 8, 5)))
		c.registrar(t, c.cuidadora(0), antes)
		c.exigirMarca(t, antes.ID)
		c.registrarEm(t, c.cuidadora(0), depois, em(1, 12, 0))
		c.exigirMarca(t, depois.ID, c.Responsavel, c.Cuidadoras[2])
	})
	t.Run("só se necessário", func(t *testing.T) {
		c, _ := cenarioDeParada(t, pool)
		p := c.criada(t, c.seNecessario(t, -3), em(-3, 6, 0))
		c.parar(t, em(0, 10, 0))
		antes, depois := pelaFila(avulsa(p, em(0, 1, 0))), pelaFila(avulsa(p, em(1, 9, 0)))
		c.registrar(t, c.cuidadora(0), antes)
		c.exigirMarca(t, antes.ID)
		c.registrarEm(t, c.cuidadora(0), depois, em(1, 12, 0))
		c.exigirMarca(t, depois.ID, c.Responsavel, c.Cuidadoras[2])
	})
	t.Run("a parada de outro remédio não marca", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		outro := c
		outro.remedio = uuid.New()
		c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
			VALUES ($1, $2, 'Outro fictício', 'ml', 'oral', 30, false, 10)`, outro.remedio, c.Paciente)
		outro.parar(t, em(0, 10, 0))
		e := envio(p, Dada, em(0, 11, 0))
		c.recusar(t, c.cuidadora(0), confirmada(e), 422, "entrada_invalida", "confirmacoes")
		c.registrar(t, c.cuidadora(0), e)
		c.exigirMarca(t, e.ID)
	})
}

func TestFilaComVolta(t *testing.T) { // RF-42
	pool := testebanco.Novo(t)
	// Desfeita, a prescrição perde o vínculo: só a hora do fato acha a parada.
	t.Run("desfeita", func(t *testing.T) {
		for ocorrido, dentro := range map[time.Time]bool{
			em(0, 8, 5): false, em(0, 10, 0): true, em(0, 10, 59): true, em(0, 11, 0): false,
		} {
			c, p := cenarioDeParada(t, pool)
			c.pararEDesfazer(t, em(0, 10, 0), em(0, 11, 0))
			e := pelaFila(envio(p, Dada, ocorrido))
			c.registrar(t, c.cuidadora(0), e)
			c.conferirTotais(t, umaBaixa)
			if dentro {
				c.exigirMarca(t, e.ID, c.Responsavel, c.Cuidadoras[2])
			} else {
				c.exigirMarca(t, e.ID)
			}
			c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "20:00=pendente")
		}
	})
	t.Run("dose nova", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), []string{"20:00"}, "08:00", "20:00")
		c.conferir(t, 0, em(0, 12, 0), "20:00=pendente")
		e := pelaFila(envio(p, Dada, em(0, 8, 5)))
		// O relógio de quem chamou é anterior à parada, que entrou na espera pela trava.
		c.registrarEm(t, c.cuidadora(0), e, em(0, 9, 55))
		c.registrar(t, c.cuidadora(0), e)
		c.conferirTotais(t, umaBaixa)
		c.exigirMarca(t, e.ID)
		c.conferir(t, 0, em(0, 12, 0), "08:00=dada", "20:00=conferir_antes")
		c.exigirConferencia(t, e.ID, c.Responsavel, c.Cuidadoras[2])
	})
	// A volta trouxe outra dose. A antiga segue parada, mesmo com hora posterior à volta.
	t.Run("a antiga dada depois da volta", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), []string{"20:00"}, "20:00")
		e := pelaFila(envio(p, Dada, em(0, 11, 30)))
		c.registrar(t, c.cuidadora(0), e)
		c.exigirMarca(t, e.ID, c.Responsavel, c.Cuidadoras[2])
	})
	t.Run("a nova depois da volta", func(t *testing.T) {
		c, _ := cenarioDeParada(t, pool)
		nova := c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "11:30")
		e := doseEm(nova, em(0, 11, 30), em(0, 11, 30))
		c.registrar(t, c.cuidadora(0), e)
		c.exigirMarca(t, e.ID)
	})
}

func TestFilaDepoisDoFim(t *testing.T) { // RF-42
	c, p := cenarioDeParada(t, testebanco.Novo(t))
	avulso := c.criada(t, c.seNecessario(t, -3), em(-3, 6, 0))
	c.executar(t, `UPDATE prescricoes SET fim = $1, fim_previsto = $1`, data(1))
	c.parar(t, em(0, 10, 0))
	for _, origem := range []string{NaHora, Fila} {
		e, a := doseEm(p, em(2, 8, 0), em(2, 8, 5)), avulsa(avulso, em(2, 8, 5))
		e.Origem, a.Origem = origem, origem
		c.recusarEm(t, e, em(2, 12, 0), "prevista_para")
		c.recusarEm(t, a, em(2, 12, 0), "ocorrido_em")
	}
	c.registrarEm(t, c.cuidadora(0), pelaFila(doseEm(p, em(1, 20, 0), em(1, 20, 5))), em(2, 12, 0))
}

func TestNaHoraAntes(t *testing.T) { // RF-41
	pool := testebanco.Novo(t)
	parar := func(t *testing.T, c cenario, _ uuid.UUID) { c.parar(t, em(0, 10, 0)) }
	voltar := func(t *testing.T, c cenario, _ uuid.UUID) {
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), []string{"20:00"}, "20:00")
	}
	trocar := func(t *testing.T, c cenario, p uuid.UUID) { c.trocarEParar(t, p) }
	for nome, caso := range map[string]struct {
		preparar func(*testing.T, cenario, uuid.UUID)
		dia      int
	}{
		"hoje": {parar, 0}, "ontem": {parar, -1}, "ontem, trocada antes da parada": {trocar, -1},
		"hoje, de volta com dose nova": {voltar, 0}, "ontem, de volta com dose nova": {voltar, -1},
	} {
		t.Run(nome, func(t *testing.T) {
			c, p := cenarioDeParada(t, pool)
			caso.preparar(t, c, p)
			e := doseEm(p, em(caso.dia, 8, 0), em(caso.dia, 8, 5))
			c.registrar(t, c.cuidadora(0), e)
			c.conferirTotais(t, umaBaixa)
			c.exigirMarca(t, e.ID)
		})
	}
	// O app confirma, e a pessoa corrige a hora para antes da parada.
	t.Run("confirmada à toa", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.parar(t, em(0, 10, 0))
		e := confirmada(envio(p, Dada, em(0, 8, 5)))
		c.registrar(t, c.cuidadora(0), e)
		c.exigirMarca(t, e.ID)
	})
}

func TestNaHoraDepois(t *testing.T) { // RF-43
	pool := testebanco.Novo(t)
	exigir := func(t *testing.T, c cenario, e Entrada, hora string) {
		t.Helper()
		c.recusar(t, c.cuidadora(0), e, 409, "fora_do_limite", frase(hora))
	}
	t.Run("parado", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.parar(t, em(0, 10, 5))
		exigir(t, c, envio(p, Dada, em(0, 10, 5)), "10h05")
		exigir(t, c, envio(p, Dada, em(0, 11, 0)), "10h05")
		exigir(t, c, doseEm(p, em(-1, 20, 0), em(0, 11, 0)), "10h05")
	})
	t.Run("só se necessário", func(t *testing.T) {
		c, _ := cenarioDeParada(t, pool)
		p := c.criada(t, c.seNecessario(t, -3), em(-3, 6, 0))
		c.parar(t, em(0, 10, 5))
		exigir(t, c, avulsa(p, em(0, 11, 0)), "10h05")
	})
	// Uma confirmação só libera os dois fatos, então a pergunta traz os dois.
	t.Run("só se necessário, com o intervalo ferido", func(t *testing.T) {
		c, _ := cenarioDeParada(t, pool)
		p := c.criada(t, c.seNecessario(t, -3), em(-3, 6, 0))
		c.relatar(t, relato{prescricao: p, ocorrido: em(0, 9, 0)})
		c.parar(t, em(0, 10, 5))
		e := avulsa(p, em(0, 11, 0))
		c.recusar(t, c.cuidadora(0), e, 409, "fora_do_limite", frase("10h05")+" Última dose em 02/03 às 9h00, por Cuidadora Um.")
		c.registrar(t, c.cuidadora(0), confirmada(e))
		c.exigirMarca(t, e.ID, c.Responsavel)
	})
	t.Run("só se necessário, com o máximo do dia ferido", func(t *testing.T) {
		c, _ := cenarioDeParada(t, pool)
		p := c.criada(t, c.seNecessario(t, -3), em(-3, 6, 0))
		c.executar(t, `UPDATE prescricoes SET intervalo_minimo_min = 60, maximo_dia = 1 WHERE id = $1`, p)
		c.relatar(t, relato{prescricao: p, ocorrido: em(0, 1, 0)})
		c.parar(t, em(0, 10, 5))
		c.recusar(t, c.cuidadora(0), avulsa(p, em(0, 11, 0)), 409, "fora_do_limite",
			frase("10h05")+" Última dose em 02/03 às 1h00, por Cuidadora Um.")
	})
	// O dia é o do fuso da família: 23h30 em São Paulo já é outro dia em UTC.
	t.Run("parada de outro dia", func(t *testing.T) {
		for _, caso := range []struct {
			parou  time.Time
			quando string
		}{
			{em(-2, 10, 5), "em 28 de fevereiro, às 10h05"},
			{em(-1, 23, 30), "em 1 de março, às 23h30"},
			{em(0, 0, 0), "às 0h00"},
		} {
			c, p := cenarioDeParada(t, pool)
			c.parar(t, caso.parou)
			c.recusar(t, c.cuidadora(0), envio(p, Dada, em(0, 11, 0)), 409, "fora_do_limite",
				"Este remédio parou de ser usado "+caso.quando+", por Responsável Fictício.")
		}
	})
	t.Run("trocada antes da parada", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.trocarEParar(t, p)
		e := doseEm(p, em(-1, 20, 0), em(0, 11, 0))
		exigir(t, c, e, "10h00")
		c.registrar(t, c.cuidadora(0), confirmada(e))
		c.exigirMarca(t, e.ID, c.Responsavel)
	})
	// Cada fato responde pela parada da hora dele.
	t.Run("duas paradas", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.pararEDesfazer(t, em(0, 8, 30), em(0, 9, 0))
		c.parar(t, em(0, 10, 0))
		exigir(t, c, envio(p, Dada, em(0, 8, 40)), "8h30")
		exigir(t, c, envio(p, Dada, em(0, 11, 0)), "10h00")
		c.registrar(t, c.cuidadora(0), envio(p, Dada, em(0, 9, 30)))
	})
	// A antiga ficou presa à primeira, e o fato caiu na segunda: vale a mais recente.
	t.Run("parado de novo", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), []string{"20:00"}, "20:00")
		c.parar(t, em(0, 11, 20))
		exigir(t, c, envio(p, Dada, em(0, 11, 10)), "10h00")
		exigir(t, c, envio(p, Dada, em(0, 11, 30)), "11h20")
	})
	// O horário caiu na parada desfeita, e a dose também: cada pergunta pede a sua confirmação.
	t.Run("desfeita", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.pararEDesfazer(t, em(0, 7, 55), em(0, 8, 30))
		e := envio(p, Dada, em(0, 8, 5))
		exigir(t, c, e, "7h55")
		c.recusar(t, c.cuidadora(0), confirmada(e), 409, "conferir_antes", "")
		e.Confirmacoes = []string{ForaDoLimite, ConferirAntes}
		c.registrar(t, c.cuidadora(0), e)
		c.exigirMarca(t, e.ID, c.Responsavel)
	})
	t.Run("detalhe fora do log", func(t *testing.T) {
		c, p := cenarioDeParada(t, pool)
		c.parar(t, em(0, 10, 5))
		var saida bytes.Buffer
		anterior := slog.Default()
		slog.SetDefault(slog.New(slog.NewTextHandler(&saida, &slog.HandlerOptions{Level: slog.LevelDebug})))
		t.Cleanup(func() { slog.SetDefault(anterior) })
		_, err := Registrar(t.Context(), c.pool, c.cuidadora(0), envio(p, Dada, em(0, 11, 0)), em(0, 12, 0))
		if err == nil || err.Error() != "fora_do_limite" {
			t.Fatalf("erro = %v", err)
		}
		web.Adaptar(func(http.ResponseWriter, *http.Request) error { return err }).
			ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", nil))
		if strings.Contains(saida.String(), "Fictício") || strings.Contains(saida.String(), "10h05") {
			t.Errorf("log com o detalhe: %s", saida.String())
		}
	})
}

// O nome do plano, TestNaHoraConfirmada, já é de antiga_test.go.
func TestNaHoraConfirmadaDepoisDaParada(t *testing.T) { // RF-43
	pool := testebanco.Novo(t)
	for nome, caso := range map[string]struct {
		envio func(*testing.T, cenario, uuid.UUID) Entrada
		saldo string
	}{
		"fixa": {func(_ *testing.T, _ cenario, p uuid.UUID) Entrada { return envio(p, Dada, em(0, 11, 0)) }, "-0.5"},
		"variável": {func(t *testing.T, c cenario, _ uuid.UUID) Entrada {
			return comQuantidade(envio(c.variavel(t), Dada, em(0, 11, 0)), "3")
		}, "-3"},
		"só se necessário": {func(t *testing.T, c cenario, _ uuid.UUID) Entrada {
			return avulsa(c.seNecessario(t, 0), em(0, 11, 0))
		}, "-2"},
	} {
		t.Run(nome, func(t *testing.T) {
			c, p := cenarioDeParada(t, pool)
			e := caso.envio(t, c, p)
			c.parar(t, em(0, 10, 5))
			c.recusar(t, c.cuidadora(0), e, 409, "fora_do_limite", frase("10h05"))
			e = confirmada(e)
			c.registrar(t, c.cuidadora(0), e)
			if r := c.registrar(t, c.cuidadora(0), e); r.Novo {
				t.Errorf("reenvio = %+v", r)
			}
			c.conferirTotais(t, totais{registros: 1, baixas: 1, saldo: caso.saldo})
			c.exigirMarca(t, e.ID, c.Responsavel)
		})
	}
}

func TestRecusadaDepois(t *testing.T) { // RF-42
	pool := testebanco.Novo(t)
	for _, origem := range []string{NaHora, Fila} {
		for _, resultado := range []string{Recusada, NaoDada} {
			c, p := cenarioDeParada(t, pool)
			c.parar(t, em(0, 10, 0))
			e := envio(p, resultado, em(0, 11, 0))
			e.Origem = origem
			c.registrar(t, c.cuidadora(0), e)
			c.conferirTotais(t, totais{registros: 1, saldo: "0"})
			c.exigirMarca(t, e.ID)
		}
	}
}

func TestConflitoDeParado(t *testing.T) { // RF-50
	pool := testebanco.Novo(t)
	for _, depois := range []bool{false, true} {
		c, p := cenarioDeParada(t, pool)
		c.registrar(t, c.cuidadora(0), envio(p, Dada, em(0, 8, 5)))
		segunda := pelaFila(envio(p, Dada, em(0, 8, 10)))
		if depois {
			c.parar(t, em(0, 10, 0))
		}
		c.registrar(t, c.cuidadora(1), segunda)
		if !depois {
			c.parar(t, em(0, 10, 0))
		}
		c.conferirTotais(t, totais{registros: 2, conflitos: 1, baixas: 1, avisos: 2, saldo: "-0.5"})
		if err := Resolver(t.Context(), c.pool, c.membro(), segunda.ID, DoseAMais, em(0, 12, 0)); err != nil {
			t.Fatal(err)
		}
		if n := c.contar(t); n.baixas != 2 || n.saldo != "-1" {
			t.Errorf("depois da resposta = %+v", n)
		}
	}
}
