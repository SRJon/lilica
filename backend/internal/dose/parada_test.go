package dose

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/testebanco"
)

// criada põe a hora de criação da prescrição: o padrão do banco é a hora do teste.
func (c cenario) criada(t *testing.T, prescricao uuid.UUID, quando time.Time) uuid.UUID {
	t.Helper()
	c.executar(t, `UPDATE prescricoes SET criada_em = $2 WHERE id = $1`, prescricao, quando)
	return prescricao
}

// antiga vale desde o dia -3, criada nesse dia.
func (c cenario) antiga(t *testing.T, horarios ...string) uuid.UUID {
	t.Helper()
	return c.criada(t, c.fixa(t, -3, nil, horarios...), em(-3, 6, 0))
}

func (c cenario) parar(t *testing.T, quando time.Time) {
	t.Helper()
	testebanco.Parada(t, c.pool, testebanco.NovaParada{Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Responsavel, Em: quando})
}

func (c cenario) pararEDesfazer(t *testing.T, quando, voltou time.Time) {
	t.Helper()
	testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Responsavel, Em: quando, VoltouEm: voltou, Desfeita: true,
	})
}

// pararEVoltar grava a volta com dose nova e devolve a prescrição dela.
func (c cenario) pararEVoltar(t *testing.T, quando, voltou time.Time, primeiroDia []string, horarios ...string) uuid.UUID {
	t.Helper()
	testebanco.Parada(t, c.pool, testebanco.NovaParada{
		Paciente: c.Paciente, Remedio: c.remedio, Autor: c.Responsavel, Em: quando, VoltouEm: voltou,
	})
	ano, mes, dia := voltou.In(saoPaulo).Date()
	n := int(time.Date(ano, mes, dia, 0, 0, 0, 0, time.UTC).Sub(data(0)).Hours() / 24)
	return c.criada(t, c.fixa(t, n, primeiroDia, horarios...), voltou)
}

// exigirPor compara o motivo da conferência de cada dose, na ordem da lista.
func exigirPor(t *testing.T, doses []DoseDoDia, esperados ...string) {
	t.Helper()
	obtidos := []string{}
	for _, d := range doses {
		obtidos = append(obtidos, d.ConferirPor)
	}
	if !slices.Equal(obtidos, esperados) {
		t.Fatalf("ConferirPor = %q, esperado %q", obtidos, esperados)
	}
}

func TestParadoSome(t *testing.T) { // RF-40
	pool := testebanco.Novo(t)
	t.Run("hoje e ontem", func(t *testing.T) {
		c := cenarioEm(t, pool)
		p := c.antiga(t, "08:00", "09:00", "20:00")
		c.relatar(t, relato{prescricao: p, prevista: em(-1, 8, 0), ocorrido: em(-1, 8, 5)})
		c.relatar(t, relato{prescricao: p, prevista: em(-1, 9, 0), ocorrido: em(-1, 9, 5), resultado: "recusada"})
		c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5)})
		c.conferir(t, -1, em(0, 9, 59), "08:00=dada", "09:00=recusada", "20:00=atrasada")
		c.parar(t, em(0, 10, 0))
		c.conferir(t, -1, em(0, 10, 5), "08:00=dada", "09:00=recusada")
		c.conferir(t, 0, em(0, 10, 5), "08:00=dada")
		c.conferir(t, 1, em(0, 10, 5))
	})
	t.Run("23h com parada à 0h10", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.antiga(t, "23:00")
		c.conferir(t, -1, em(0, 0, 9), "23:00=atrasada")
		c.parar(t, em(0, 0, 10))
		c.conferir(t, -1, em(0, 0, 11))
		c.conferir(t, 0, em(0, 0, 11))
	})
	t.Run("outro remédio continua", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.antiga(t, "08:00")
		outro := cenario{FamiliaFicticia: c.FamiliaFicticia, pool: pool, remedio: uuid.New()}
		c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
			VALUES ($1, $2, 'Outro fictício', 'ml', 'oral', 30, false, 10)`, outro.remedio, c.Paciente)
		outro.antiga(t, "21:00")
		c.parar(t, em(0, 10, 0))
		c.conferir(t, -1, em(0, 10, 5), "21:00=atrasada")
		c.conferir(t, 0, em(0, 10, 5), "21:00=pendente")
	})
}

func TestParadoAnulado(t *testing.T) {
	c := novoCenario(t)
	p := c.antiga(t, "08:00")
	for _, n := range []int{-1, 0} {
		c.anular(t, c.relatar(t, relato{prescricao: p, prevista: em(n, 8, 0), ocorrido: em(n, 8, 5)}))
	}
	c.conferir(t, -1, em(0, 9, 0), "08:00=atrasada")
	c.parar(t, em(0, 10, 0))
	c.conferir(t, -1, em(0, 10, 5))
	c.conferir(t, 0, em(0, 10, 5))
}

func TestSeNecessarioParado(t *testing.T) {
	c := novoCenario(t)
	c.criada(t, c.seNecessario(t, -3), em(-3, 6, 0))
	if doses := c.avulsas(t, 0, em(0, 9, 0)); len(doses) != 1 {
		t.Fatalf("cenário: doses = %+v", doses)
	}
	c.parar(t, em(0, 10, 0))
	for _, n := range []int{-1, 0} {
		if doses := c.avulsas(t, n, em(0, 10, 5)); len(doses) != 0 {
			t.Errorf("dia %+d: o parado aparece em se_necessario: %+v", n, doses)
		}
	}
}

func TestTrocadaAntesDaParada(t *testing.T) { // RF-58
	pool := testebanco.Novo(t)
	preparar := func(t *testing.T) (c cenario, b uuid.UUID) {
		c = cenarioEm(t, pool)
		a := c.antiga(t, "08:00", "20:00")
		b = c.criada(t, c.fixa(t, 0, nil, "21:00"), em(0, 9, 0))
		c.comecarAgora(t, a, b, em(0, 9, 0))
		c.conferir(t, -1, em(0, 9, 30), "08:00=atrasada", "20:00=atrasada")
		return c, b
	}
	t.Run("parada", func(t *testing.T) {
		c, _ := preparar(t)
		c.parar(t, em(0, 10, 0))
		c.conferir(t, -1, em(0, 10, 5))
		c.conferir(t, 0, em(0, 10, 5))
	})
	t.Run("desfeita", func(t *testing.T) {
		c, b := preparar(t)
		c.pararEDesfazer(t, em(0, 10, 0), em(0, 11, 0))
		if d := c.conferir(t, 0, em(0, 11, 5), "21:00=pendente")[0]; d.Prescricao != b {
			t.Error("a dose que volta não é a de B")
		}
	})
	t.Run("volta com dose nova", func(t *testing.T) {
		c, _ := preparar(t)
		nova := c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "22:00")
		c.conferir(t, -1, em(0, 11, 5))
		if d := c.conferir(t, 0, em(0, 11, 5), "22:00=pendente")[0]; d.Prescricao != nova {
			t.Error("a dose de hoje não é a nova")
		}
		// A volta já encerrada fica para trás, e a de antes dela não reaparece.
		c.conferir(t, -1, em(3, 9, 0))
		c.conferir(t, 1, em(3, 9, 0), "22:00=atrasada")
	})
}

func TestDentroDaParadaDesfeita(t *testing.T) { // RF-45
	c := novoCenario(t)
	c.antiga(t, "07:00", "08:00", "20:00")
	c.pararEDesfazer(t, em(0, 7, 55), em(0, 8, 5))
	exigirPor(t, c.conferir(t, 0, em(0, 8, 6), "07:00=atrasada", "08:00=conferir_antes", "20:00=pendente"), "", PorParada, "")
	exigirPor(t, c.conferir(t, -1, em(0, 8, 6), "07:00=atrasada", "08:00=atrasada", "20:00=atrasada"), "", "", "")

	// Dar esta dose pede a confirmação, como em toda dose em conferência.
	if d := c.doDia(t, 0, em(0, 8, 6)); !d[1].conferir || d[0].conferir || d[2].conferir {
		t.Error("só a dose das 8h pede a confirmação")
	}
}

func TestDuasParadasDesfeitas(t *testing.T) {
	c := novoCenario(t)
	c.antiga(t, "08:00", "09:10", "20:00")
	c.pararEDesfazer(t, em(0, 7, 55), em(0, 8, 5))
	c.pararEDesfazer(t, em(0, 9, 0), em(0, 9, 30))
	exigirPor(t, c.conferir(t, 0, em(0, 9, 31), "08:00=conferir_antes", "09:10=conferir_antes", "20:00=pendente"), PorParada, PorParada, "")
}

func TestLimitesDoIntervalo(t *testing.T) {
	c := novoCenario(t)
	c.antiga(t, "07:59", "08:00", "08:59", "09:00")
	c.pararEDesfazer(t, em(0, 8, 0), em(0, 9, 0))
	c.conferir(t, 0, em(0, 9, 1), "07:59=atrasada", "08:00=conferir_antes", "08:59=conferir_antes", "09:00=atrasada")
}

func TestVoltaNoMesmoDia(t *testing.T) { // RF-65
	c := novoCenario(t)
	antiga := c.antiga(t, "08:00", "20:00")
	c.relatar(t, relato{prescricao: antiga, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5)})
	nova := c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), []string{"20:00"}, "08:00", "20:00")
	doses := c.conferir(t, 0, em(0, 11, 5), "08:00=dada", "20:00=pendente")
	exigirPor(t, doses, "", "")
	if doses[0].Prescricao != antiga || doses[1].Prescricao != nova {
		t.Error("a dose dada é da antiga, e a pendente é da nova")
	}
}

// RF-66 não passou pelo consenso: a dose adiantada pede conferência nas duas pendentes.
func TestRF66DoseAdiantada(t *testing.T) {
	pool := testebanco.Novo(t)
	preparar := func(t *testing.T, resultado string) (c cenario, antiga, nova, registro uuid.UUID) {
		c = cenarioEm(t, pool)
		antiga = c.antiga(t, "12:00")
		registro = c.relatar(t, relato{prescricao: antiga, prevista: em(0, 12, 0), ocorrido: em(0, 9, 50), resultado: resultado})
		nova = c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "12:00", "20:00")
		return c, antiga, nova, registro
	}
	// porPrescricao separa as duas das 12h, que empatam na hora.
	porPrescricao := func(doses []DoseDoDia, p uuid.UUID) (linhas []string) {
		for _, d := range doses {
			if d.Prescricao == p {
				linhas = append(linhas, d.PrevistaPara.In(saoPaulo).Format("15:04")+"="+d.Situacao+"/"+d.ConferirPor)
			}
		}
		return linhas
	}
	exigir := func(t *testing.T, doses []DoseDoDia, p uuid.UUID, esperadas ...string) {
		t.Helper()
		if obtidas := porPrescricao(doses, p); !slices.Equal(obtidas, esperadas) {
			t.Errorf("doses = %v, esperado %v", obtidas, esperadas)
		}
	}
	t.Run("dada", func(t *testing.T) {
		c, antiga, nova, registro := preparar(t, Dada)
		doses := c.doDia(t, 0, em(0, 11, 5))
		if len(doses) != 3 {
			t.Fatalf("doses = %d, esperado 3", len(doses))
		}
		exigir(t, doses, antiga, "12:00=dada/")
		exigir(t, doses, nova, "12:00=conferir_antes/mudanca", "20:00=conferir_antes/mudanca")
		exigir(t, c.doDia(t, 1, em(0, 11, 5)), nova, "12:00=pendente/", "20:00=pendente/")
		c.anular(t, registro)
		exigir(t, c.doDia(t, 0, em(0, 11, 5)), nova, "12:00=pendente/", "20:00=pendente/")
	})
	t.Run("recusada não marca", func(t *testing.T) {
		c, _, nova, _ := preparar(t, Recusada)
		exigir(t, c.doDia(t, 0, em(0, 11, 5)), nova, "12:00=pendente/", "20:00=pendente/")
	})
	t.Run("horário igual à volta marca, e anterior não", func(t *testing.T) {
		for horario, situacao := range map[string]string{"10:59": "pendente/", "11:00": "conferir_antes/mudanca"} {
			c := cenarioEm(t, pool)
			antiga := c.antiga(t, horario)
			prevista := em(0, 11, 0)
			if horario == "10:59" {
				prevista = em(0, 10, 59)
			}
			c.relatar(t, relato{prescricao: antiga, prevista: prevista, ocorrido: em(0, 9, 50)})
			nova := c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "20:00")
			exigir(t, c.doDia(t, 0, em(0, 11, 5)), nova, "20:00="+situacao)
		}
	})
	t.Run("a dose da própria nova não marca", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.antiga(t, "08:00")
		nova := c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "12:00", "20:00")
		c.relatar(t, relato{prescricao: nova, prevista: em(0, 12, 0), ocorrido: em(0, 11, 50)})
		exigir(t, c.doDia(t, 0, em(0, 12, 5)), nova, "12:00=dada/", "20:00=pendente/")
	})
	t.Run("virada do dia", func(t *testing.T) {
		c := cenarioEm(t, pool)
		antiga := c.antiga(t, "00:30")
		c.relatar(t, relato{prescricao: antiga, prevista: em(1, 0, 30), ocorrido: em(0, 23, 40)})
		nova := c.pararEVoltar(t, em(0, 23, 45), em(0, 23, 50), []string{}, "00:30", "20:00")
		exigir(t, c.doDia(t, 1, em(0, 23, 55)), nova, "00:30=conferir_antes/mudanca", "20:00=conferir_antes/mudanca")
	})
}

func TestConferirPor(t *testing.T) {
	c := novoCenario(t)
	antiga := c.antiga(t, "08:00", "20:00")
	nova := c.criada(t, c.fixa(t, 0, []string{"09:00", "20:00"}, "09:00", "20:00"), em(0, 8, 30))
	c.comecarAgora(t, antiga, nova, em(0, 8, 30))
	c.relatar(t, relato{prescricao: antiga, prevista: em(0, 8, 0), ocorrido: em(0, 8, 0), gravado: em(0, 8, 40)})
	exigirPor(t, c.conferir(t, 0, em(0, 8, 45), "08:00=dada", "09:00=conferir_antes", "20:00=conferir_antes"), "", PorMudanca, PorMudanca)

	c.pararEDesfazer(t, em(0, 8, 50), em(0, 9, 10))
	exigirPor(t, c.conferir(t, 0, em(0, 9, 15), "08:00=dada", "09:00=conferir_antes", "20:00=conferir_antes"), "", PorParada, PorMudanca)

	// A recusada não está em `conferir_antes`, mas dar a dose ainda pede a confirmação.
	c.relatar(t, relato{prescricao: nova, prevista: em(0, 9, 0), ocorrido: em(0, 9, 20), resultado: "recusada"})
	doses := c.conferir(t, 0, em(0, 9, 25), "08:00=dada", "09:00=recusada", "20:00=conferir_antes")
	exigirPor(t, doses, "", "", PorMudanca)
	if !doses[1].conferir {
		t.Error("a recusada deixou de pedir a confirmação")
	}

	corpo, err := json.Marshal(montarDia(data(0), doses, nil))
	if err != nil {
		t.Fatal(err)
	}
	var dia struct {
		Doses []map[string]any `json:"doses"`
	}
	if err := json.Unmarshal(corpo, &dia); err != nil {
		t.Fatal(err)
	}
	for i, quer := range []any{nil, nil, "mudanca"} {
		if v, existe := dia.Doses[i]["conferir_por"]; !existe || v != quer {
			t.Errorf("dose %d: conferir_por = %v (existe: %t), esperado %v", i, v, existe, quer)
		}
	}
}

// exigirSemRegistro compara as doses da ficha, no formato `dia HH:MM`.
func (c cenario) exigirSemRegistro(t *testing.T, agora time.Time, esperadas ...string) (doses []DoseJSON) {
	t.Helper()
	err := banco.EmTransacao(t.Context(), c.pool, func(tx pgx.Tx) (err error) {
		doses, err = SemRegistro(t.Context(), tx, c.membro(), c.remedio, agora)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if doses == nil {
		t.Fatal("a lista vazia sai nula no JSON")
	}
	obtidas := []string{}
	for _, d := range doses {
		if d.RemedioID != c.remedio {
			t.Errorf("dose de outro remédio: %+v", d)
		}
		obtidas = append(obtidas, d.PrevistaPara.In(saoPaulo).Format("02 15:04"))
	}
	if !slices.Equal(obtidas, esperadas) {
		t.Fatalf("sem registro = %v, esperado %v", obtidas, esperadas)
	}
	return doses
}

func TestSemRegistro(t *testing.T) { // RF-41 e RF-45. O dia zero é 02.
	pool := testebanco.Novo(t)
	t.Run("parado", func(t *testing.T) {
		c := cenarioEm(t, pool)
		p := c.antiga(t, "08:00", "10:00", "11:00")
		outro := cenario{FamiliaFicticia: c.FamiliaFicticia, pool: pool, remedio: uuid.New()}
		c.executar(t, `INSERT INTO remedios (id, paciente_id, nome, unidade, via, rendimento, exige_receita, prazo_aviso_dias)
			VALUES ($1, $2, 'Outro fictício', 'ml', 'oral', 30, false, 10)`, outro.remedio, c.Paciente)
		outro.antiga(t, "07:00")
		c.exigirSemRegistro(t, em(0, 9, 0))
		c.parar(t, em(0, 10, 0))
		// A das 10h de hoje já caiu dentro da parada.
		esperadas := []string{"01 08:00", "01 10:00", "01 11:00", "02 08:00"}
		c.exigirSemRegistro(t, em(0, 12, 0), esperadas...)
		// Os dias contam da parada, e não de quem abre a ficha.
		c.exigirSemRegistro(t, em(5, 12, 0), esperadas...)

		c.relatar(t, relato{prescricao: p, prevista: em(-1, 8, 0), ocorrido: em(-1, 8, 5)})
		c.relatar(t, relato{prescricao: p, prevista: em(-1, 10, 0), ocorrido: em(-1, 10, 5), resultado: "nao_dada"})
		hoje := c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5)})
		c.exigirSemRegistro(t, em(0, 12, 0), "01 11:00")
		c.anular(t, hoje)
		c.exigirSemRegistro(t, em(0, 12, 0), "01 11:00", "02 08:00")
		c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5)})
		c.relatar(t, relato{prescricao: p, prevista: em(-1, 11, 0), ocorrido: em(-1, 11, 5)})
		c.exigirSemRegistro(t, em(0, 12, 0))
	})
	t.Run("trocada antes da parada", func(t *testing.T) {
		c := cenarioEm(t, pool)
		a := c.antiga(t, "08:00")
		b := c.criada(t, c.fixa(t, 0, []string{"09:30"}, "08:00", "09:30"), em(0, 9, 0))
		c.comecarAgora(t, a, b, em(0, 9, 0))
		c.parar(t, em(0, 10, 0))
		c.exigirSemRegistro(t, em(0, 12, 0), "01 08:00", "02 09:30")
	})
	// O servidor de antes da parada aceita dose nova em remédio parado. A dose dela é cobrada
	// na lista, e a ficha só traz o que venceu antes da parada.
	t.Run("dose nova com a parada aberta", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.antiga(t, "08:00")
		c.parar(t, em(0, 10, 0))
		c.criada(t, c.fixa(t, 0, nil, "12:00"), em(0, 11, 0))
		c.conferir(t, 0, em(0, 12, 5), "12:00=atrasada")
		c.exigirSemRegistro(t, em(0, 12, 5), "01 08:00", "02 08:00")
	})
	t.Run("parado de novo no mesmo dia", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.antiga(t, "08:00", "12:00")
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "13:00")
		c.exigirSemRegistro(t, em(0, 13, 30), "01 08:00", "01 12:00", "02 08:00")
		c.parar(t, em(0, 14, 0))
		// A das 12h da antiga caiu depois da primeira parada, e ninguém a esperava.
		c.exigirSemRegistro(t, em(0, 15, 0), "01 08:00", "01 12:00", "02 08:00", "02 13:00")
	})
	t.Run("de volta com dose nova", func(t *testing.T) {
		c := cenarioEm(t, pool)
		p := c.antiga(t, "08:00", "12:00")
		// A nova também prevê as 8h de hoje. A dela é cobrada na lista, e não na ficha.
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "08:00", "20:00")
		c.conferir(t, -1, em(0, 11, 5))
		c.conferir(t, 0, em(0, 11, 5), "08:00=atrasada", "20:00=pendente")
		for _, d := range c.exigirSemRegistro(t, em(0, 11, 5), "01 08:00", "01 12:00", "02 08:00") {
			if d.PrescricaoID != p {
				t.Errorf("a dose de %s não é da antiga", d.PrevistaPara)
			}
		}
		c.exigirSemRegistro(t, em(5, 9, 0), "01 08:00", "01 12:00", "02 08:00")

		c.relatar(t, relato{prescricao: p, prevista: em(-1, 8, 0), ocorrido: em(-1, 8, 5), resultado: "recusada"})
		hoje := c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5)})
		c.exigirSemRegistro(t, em(0, 11, 5), "01 12:00")
		c.anular(t, hoje)
		c.exigirSemRegistro(t, em(0, 11, 5), "01 12:00", "02 08:00")
	})
	t.Run("desfeita e depois dose nova", func(t *testing.T) {
		c := cenarioEm(t, pool)
		p := c.antiga(t, "07:00", "08:00", "20:00")
		c.pararEDesfazer(t, em(-2, 7, 55), em(-2, 8, 5))
		c.pararEDesfazer(t, em(0, 7, 55), em(0, 8, 5))
		c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "21:00")
		// A das 8h de hoje vale pelas duas paradas e sai uma vez. A do dia 28 é só da desfeita.
		c.exigirSemRegistro(t, em(0, 11, 5), "28 08:00", "01 07:00", "01 08:00", "01 20:00", "02 07:00", "02 08:00")
		c.relatar(t, relato{prescricao: p, prevista: em(-2, 8, 0), ocorrido: em(-2, 8, 5)})
		c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 5)})
		c.exigirSemRegistro(t, em(0, 11, 5), "01 07:00", "01 08:00", "01 20:00", "02 07:00")

		// Outra parada aberta soma as dela, sem esconder as anteriores.
		c.parar(t, em(3, 10, 0))
		c.exigirSemRegistro(t, em(3, 10, 5), "01 07:00", "01 08:00", "01 20:00", "02 07:00", "04 21:00")
	})
	t.Run("dose nova e depois desfeita", func(t *testing.T) {
		c := cenarioEm(t, pool)
		c.antiga(t, "08:00")
		nova := c.pararEVoltar(t, em(0, 10, 0), em(0, 11, 0), nil, "13:00", "20:00")
		c.pararEDesfazer(t, em(0, 12, 55), em(0, 13, 5))
		doses := c.exigirSemRegistro(t, em(0, 13, 6), "01 08:00", "02 08:00", "02 13:00")
		if d := doses[2]; d.PrescricaoID != nova || d.ConferirPor == nil || *d.ConferirPor != PorParada {
			t.Errorf("dose = %+v", d)
		}
	})
	t.Run("desfeito", func(t *testing.T) {
		c := cenarioEm(t, pool)
		p := c.antiga(t, "00:02", "07:00", "08:00", "23:50")
		c.pararEDesfazer(t, em(0, 7, 55), em(0, 8, 5))
		doses := c.exigirSemRegistro(t, em(0, 8, 6), "02 08:00")
		if d := doses[0]; d.Situacao != ConferirAntes || d.ConferirPor == nil || *d.ConferirPor != PorParada || d.PrescricaoID != p {
			t.Errorf("dose = %+v", d)
		}
		// A segunda parada vira o dia. As duas ficam até alguém registrar.
		c.pararEDesfazer(t, em(0, 23, 45), em(1, 0, 5))
		c.exigirSemRegistro(t, em(4, 9, 0), "02 08:00", "02 23:50", "03 00:02")
		c.relatar(t, relato{prescricao: p, prevista: em(0, 8, 0), ocorrido: em(0, 8, 10), resultado: "recusada"})
		c.exigirSemRegistro(t, em(4, 9, 0), "02 23:50", "03 00:02")
		c.relatar(t, relato{prescricao: p, prevista: em(0, 23, 50), ocorrido: em(1, 0, 6)})
		c.exigirSemRegistro(t, em(4, 9, 0), "03 00:02")
		c.relatar(t, relato{prescricao: p, prevista: em(1, 0, 2), ocorrido: em(1, 0, 7)})
		c.exigirSemRegistro(t, em(4, 9, 0))
	})
}
