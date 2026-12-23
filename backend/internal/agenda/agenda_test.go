package agenda

import (
	"testing"
	"time"

	"github.com/shopspring/decimal"
)

// Offset fixo: o teste não depende de tzdata no container.
var fuso = time.FixedZone("paciente", -3*60*60)

var todosOsDias = []time.Weekday{
	time.Sunday, time.Monday, time.Tuesday, time.Wednesday,
	time.Thursday, time.Friday, time.Saturday,
}

// 2026-03-02 é segunda-feira. A data vem em UTC, como o pgx entrega a coluna `date`.
func data(dia int) time.Time {
	return time.Date(2026, time.March, dia, 0, 0, 0, 0, time.UTC)
}

func hora(dia, h, m int) time.Time {
	return time.Date(2026, time.March, dia, h, m, 0, 0, fuso)
}

func ponteiro[T any](v T) *T { return &v }

func fixa() Prescricao {
	return Prescricao{
		Tipo:       Fixa,
		Quantidade: decimal.NewFromInt(2),
		Horarios:   []Horario{{Hora: 8}, {Hora: 20}},
		DiasSemana: todosOsDias,
		Inicio:     data(2),
	}
}

func conferir(t *testing.T, obtidas []time.Time, esperadas ...time.Time) {
	t.Helper()
	if len(obtidas) != len(esperadas) {
		t.Fatalf("doses = %v, esperado %v", obtidas, esperadas)
	}
	for i := range esperadas {
		if !obtidas[i].Equal(esperadas[i]) {
			t.Errorf("dose %d = %v, esperado %v", i, obtidas[i], esperadas[i])
		}
	}
}

func TestDoisHorarios(t *testing.T) {
	p := fixa()
	p.Horarios = []Horario{{Hora: 20}, {Hora: 8}}
	// 8h e 20h em UTC-3 são 11h e 23h em UTC. A saída vem em ordem de hora.
	conferir(t, DosesDoDia(p, data(3), fuso),
		time.Date(2026, time.March, 3, 11, 0, 0, 0, time.UTC),
		time.Date(2026, time.March, 3, 23, 0, 0, 0, time.UTC))
	if p.Horarios[0].Hora != 20 {
		t.Error("DosesDoDia alterou a ordem dos horários da prescrição")
	}
}

func TestDiaDaSemana(t *testing.T) {
	p := fixa()
	p.DiasSemana = []time.Weekday{time.Monday, time.Wednesday}
	conferir(t, DosesDoDia(p, data(3), fuso))
	conferir(t, DosesDoDia(p, data(4), fuso), hora(4, 8, 0), hora(4, 20, 0))
}

func TestAntesDoInicio(t *testing.T) {
	conferir(t, DosesDoDia(fixa(), data(1), fuso))
}

// RF-19: a primeira prescrição e o "começar agora" limitam só o dia do início.
func TestPrimeiroDia(t *testing.T) {
	p := fixa()
	p.HorariosPrimeiroDia = []Horario{{Hora: 20}}
	conferir(t, DosesDoDia(p, data(2), fuso), hora(2, 20, 0))
	conferir(t, DosesDoDia(p, data(3), fuso), hora(3, 8, 0), hora(3, 20, 0))

	p.HorariosPrimeiroDia = []Horario{}
	conferir(t, DosesDoDia(p, data(2), fuso))

	p.HorariosPrimeiroDia = nil
	conferir(t, DosesDoDia(p, data(2), fuso), hora(2, 8, 0), hora(2, 20, 0))
}

// RF-19: na troca comum, o dia atual termina na antiga.
func TestSubstituidaAmanha(t *testing.T) {
	p := fixa()
	p.Fim = ponteiro(data(5))
	conferir(t, DosesDoDia(p, data(5), fuso), hora(5, 8, 0), hora(5, 20, 0))
	conferir(t, DosesDoDia(p, data(6), fuso))
}

// RF-19: com `comecar_agora`, a antiga para de gerar dose no próprio dia.
func TestEncerradaAgora(t *testing.T) {
	p := fixa()
	// 22h30 do dia 5 no fuso do paciente já é dia 6 em UTC.
	p.EncerradaEm = ponteiro(hora(5, 22, 30).UTC())
	conferir(t, DosesDoDia(p, data(4), fuso), hora(4, 8, 0), hora(4, 20, 0))
	conferir(t, DosesDoDia(p, data(5), fuso))
	conferir(t, DosesDoDia(p, data(6), fuso))
}

// RF-32: a dose antiga que chega depois de `comecar_agora` ainda é reconhecida.
func TestDoseExisteNaEncerrada(t *testing.T) {
	p := fixa()
	p.EncerradaEm = ponteiro(hora(5, 22, 30).UTC())
	casos := []struct {
		nome     string
		prevista time.Time
		existe   bool
	}{
		{"antes do encerramento", hora(4, 8, 0), true},
		{"8h do dia do encerramento", hora(5, 8, 0), true},
		{"20h do dia, em UTC", hora(5, 20, 0).UTC(), true},
		{"horário que a prescrição não tem", hora(5, 8, 1), false},
		{"dia seguinte ao encerramento", hora(6, 8, 0), false},
		{"antes do início", hora(1, 8, 0), false},
	}
	for _, c := range casos {
		if obtido := DoseExiste(p, c.prevista, fuso); obtido != c.existe {
			t.Errorf("%s: DoseExiste = %v, esperado %v", c.nome, obtido, c.existe)
		}
	}
}

func TestConsumoSemanal(t *testing.T) {
	p := fixa()
	p.Horarios = []Horario{{Hora: 8}}
	p.DiasSemana = []time.Weekday{time.Monday, time.Wednesday, time.Friday}
	if obtido := ConsumoDiario(p).StringFixed(3); obtido != "0.857" {
		t.Errorf("consumo = %s, esperado 0.857", obtido)
	}
}

// RF-08: o arredondamento do consumo não pode tirar um dia da previsão.
func TestConsumoNaoTiraDia(t *testing.T) {
	p := fixa()
	p.Horarios = []Horario{{Hora: 8}}
	p.Quantidade = decimal.NewFromInt(1)
	for n := 1; n <= 7; n++ {
		p.DiasSemana = todosOsDias[:n]
		// n doses por semana: saldo n dura exatamente 7 dias.
		dias := decimal.NewFromInt(int64(n)).Div(ConsumoDiario(p)).Floor()
		if !dias.Equal(decimal.NewFromInt(7)) {
			t.Errorf("%d dias por semana: saldo de uma semana dá %s dias", n, dias)
		}
	}
}

func TestConsumoVariavel(t *testing.T) {
	p := fixa()
	p.Tipo = Variavel
	p.Quantidade = decimal.Zero
	p.ReferenciaDia = decimal.RequireFromString("22.5")
	if obtido := ConsumoDiario(p); !obtido.Equal(p.ReferenciaDia) {
		t.Errorf("consumo = %s, esperado 22.5", obtido)
	}
	conferir(t, DosesDoDia(p, data(3), fuso), hora(3, 8, 0), hora(3, 20, 0))

	p.ReferenciaDia = decimal.NewFromInt(14)
	p.DiasSemana = []time.Weekday{time.Monday, time.Wednesday, time.Friday}
	if obtido := ConsumoDiario(p); !obtido.Equal(decimal.NewFromInt(6)) {
		t.Errorf("consumo em três dias por semana = %s, esperado 6", obtido)
	}
}

func TestSoSeNecessario(t *testing.T) {
	// Os horários preenchidos provam que quem decide é o tipo.
	p := fixa()
	p.Tipo = SeNecessario
	conferir(t, DosesDoDia(p, data(3), fuso))
	if DoseExiste(p, hora(3, 8, 0), fuso) {
		t.Error("DoseExiste = true para prescrição só se necessário")
	}
	if obtido := ConsumoDiario(p); !obtido.IsZero() {
		t.Errorf("consumo = %s, esperado zero", obtido)
	}
}
