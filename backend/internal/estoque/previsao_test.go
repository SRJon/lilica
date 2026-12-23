package estoque

import (
	"testing"
	"time"

	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/repository"
)

var semanaInteira = []time.Weekday{
	time.Sunday, time.Monday, time.Tuesday, time.Wednesday,
	time.Thursday, time.Friday, time.Saturday,
}

// marco devolve um dia de março de 2026. O dia 2 é segunda-feira.
func marco(dia int) time.Time {
	return time.Date(2026, time.March, dia, 0, 0, 0, 0, time.UTC)
}

func qtd(s string) decimal.Decimal { return decimal.RequireFromString(s) }

func ref[T any](v T) *T { return &v }

// fixaDe começa em 2 de março, todos os dias, com uma dose por horário.
func fixaDe(quantidade string, horas ...int) agenda.Prescricao {
	p := agenda.Prescricao{
		Tipo: agenda.Fixa, Quantidade: qtd(quantidade), DiasSemana: semanaInteira, Inicio: marco(2),
	}
	for _, h := range horas {
		p.Horarios = append(p.Horarios, agenda.Horario{Hora: h})
	}
	return p
}

func seNecessario(quantidade string) agenda.Prescricao {
	return agenda.Prescricao{
		Tipo: agenda.SeNecessario, Quantidade: qtd(quantidade), DiasSemana: semanaInteira, Inicio: marco(2),
	}
}

func nosDias(p agenda.Prescricao, dias ...time.Weekday) agenda.Prescricao {
	p.DiasSemana = dias
	return p
}

var (
	comum      = repository.Remedio{PrazoAvisoDias: 10}
	comReceita = repository.Remedio{ExigeReceita: true, PrazoAvisoDias: 20}
	comMinimo  = repository.Remedio{PrazoAvisoDias: 10, SaldoMinimoDoses: ref(int32(5))}
)

func prever(saldo string, r repository.Remedio, emVigor ...agenda.Prescricao) Previsao {
	return Prever(qtd(saldo), r, emVigor)
}

func conferirDias(t *testing.T, p Previsao, esperado int) {
	t.Helper()
	if p.Dias == nil {
		t.Fatalf("Dias = nil, esperado %d", esperado)
	}
	if *p.Dias != esperado {
		t.Errorf("Dias = %d, esperado %d", *p.Dias, esperado)
	}
}

func conferirBaixo(t *testing.T, p Previsao, esperado bool) {
	t.Helper()
	if p.Baixo != esperado {
		t.Errorf("Baixo = %v, esperado %v", p.Baixo, esperado)
	}
}

// RF-25.
func TestGotas(t *testing.T) {
	conferirDias(t, prever("400", comum, fixaDe("10", 8, 20)), 20)
}

// RF-08.
func TestDuasPrescricoes(t *testing.T) {
	conferirDias(t, prever("30", comum, fixaDe("1", 8), fixaDe("2", 20)), 10)
}

// RF-08: o consumo variável usa a referência do dia.
func TestDoseVariavel(t *testing.T) {
	insulina := fixaDe("0", 8, 20)
	insulina.Tipo, insulina.ReferenciaDia = agenda.Variavel, qtd("20")
	conferirDias(t, prever("240", comum, insulina), 12)
}

// RF-08: a divisão é para baixo, sem perder o dia que fecha a conta.
func TestArredondaParaBaixo(t *testing.T) {
	semanal := nosDias(fixaDe("1", 8), time.Monday)
	conferirDias(t, prever("1", comum, semanal), 7)
	conferirDias(t, prever("3", comum, semanal), 21)
	conferirDias(t, prever("5", comum, fixaDe("2", 8)), 2)
	// O quociente é 1,99999999999999999995: arredondado, viraria 2.
	conferirDias(t, prever("39999999999999999999", comum, fixaDe("20000000000000000000", 8)), 1)
}

// RF-08 e RF-21.
func TestSemConsumo(t *testing.T) {
	p := prever("1", comum, seNecessario("2"))
	if p.Dias != nil {
		t.Errorf("Dias = %d, esperado nil", *p.Dias)
	}
	conferirBaixo(t, p, false) // sem saldo mínimo não há o que comparar
}

// RF-21.
func TestSaldoMinimo(t *testing.T) {
	conferirBaixo(t, prever("10", comMinimo, seNecessario("2")), true)
	conferirBaixo(t, prever("10.001", comMinimo, seNecessario("2")), false)
}

// RF-21: com duas prescrições, vale a dose maior, em qualquer ordem.
func TestSaldoMinimoDoseMaior(t *testing.T) {
	conferirBaixo(t, prever("10", comMinimo, seNecessario("1"), seNecessario("2")), true)
	conferirBaixo(t, prever("10", comMinimo, seNecessario("2"), seNecessario("1")), true)
}

// RF-21: o mínimo é da dose só se necessário. A fixa segue o prazo.
func TestSaldoMinimoNaoValeParaFixa(t *testing.T) {
	semanal := nosDias(fixaDe("2", 8), time.Monday)
	conferirBaixo(t, prever("10", comMinimo, semanal), false)
	conferirBaixo(t, prever("10", comMinimo, semanal, seNecessario("2")), true)
}

// RF-09, com o prazo que nasce da receita.
func TestPrazoReceita(t *testing.T) {
	conferirBaixo(t, prever("20", comReceita, fixaDe("1", 8)), true)
	conferirBaixo(t, prever("21", comReceita, fixaDe("1", 8)), false)
}

func TestPrazoComum(t *testing.T) {
	conferirBaixo(t, prever("10", comum, fixaDe("1", 8)), true)
	conferirBaixo(t, prever("11", comum, fixaDe("1", 8)), false)
}

func TestSaldoNegativo(t *testing.T) {
	p := prever("-3", comum, fixaDe("1", 8))
	conferirDias(t, p, 0)
	conferirBaixo(t, p, true)
}

func TestSemPrescricao(t *testing.T) {
	p := prever("0", comMinimo)
	if p.Dias != nil {
		t.Errorf("Dias = %d, esperado nil", *p.Dias)
	}
	conferirBaixo(t, p, false)
}

func TestSeNecessarioZeradoSemMinimo(t *testing.T) {
	uma := decimal.NewFromInt(1)
	prn := []agenda.Prescricao{{Tipo: agenda.SeNecessario, Quantidade: uma}}
	r := repository.Remedio{PrazoAvisoDias: 10}
	if !Prever(decimal.Zero, r, prn).Baixo {
		t.Error("remédio zerado e sem mínimo deveria avisar")
	}
	if Prever(uma, r, prn).Baixo {
		t.Error("com saldo e sem mínimo, não avisa")
	}
	fixa := []agenda.Prescricao{{Tipo: agenda.Fixa, Quantidade: uma}}
	if Prever(decimal.Zero, r, fixa).Baixo {
		t.Error("prescrição fixa sem consumo não usa o mínimo")
	}
}

// A dose variável consome a referência por dia, e só até o fim (RF-09).
func TestConsumoDaVariavelComFim(t *testing.T) {
	insulina := fixaDe("0", 8, 20)
	insulina.Tipo, insulina.ReferenciaDia = agenda.Variavel, qtd("20")
	fim := marco(11)
	insulina.Fim = &fim
	if total := Consumo([]agenda.Prescricao{insulina}, marco(10), marco(13)); !total.Equal(qtd("40")) {
		t.Errorf("consumo = %s, esperado 40", total)
	}
}
