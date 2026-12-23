package estoque

import (
	"time"

	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/agenda"
	"github.com/SRJon/lilica/backend/internal/repository"
)

// Previsao diz quando o remédio acaba e se já é hora de repor.
type Previsao struct {
	// Dias é nulo quando nenhuma prescrição gera consumo previsível.
	Dias  *int
	Baixo bool
}

// Prever calcula os dias restantes (RF-08) e se o saldo pede reposição (RF-09 e
// RF-21). `emVigor` traz as prescrições do remédio que valem no dia seguinte. O fim
// do tratamento não entra na conta: quem o considera é o pacote reposicao.
func Prever(saldo decimal.Decimal, r repository.Remedio, emVigor []agenda.Prescricao) Previsao {
	dias := diasRestantes(saldo, emVigor)
	noPrazo := dias != nil && *dias <= int(r.PrazoAvisoDias)
	return Previsao{Dias: dias, Baixo: noPrazo || noMinimo(saldo, r, emVigor)}
}

func diasRestantes(saldo decimal.Decimal, emVigor []agenda.Prescricao) *int {
	consumo := decimal.Zero
	for _, p := range emVigor {
		consumo = consumo.Add(agenda.ConsumoDiario(p))
	}
	if !consumo.IsPositive() {
		return nil
	}
	dias := 0
	if saldo.IsPositive() {
		// Div arredonda na 16ª casa e poderia somar um dia. QuoRem trunca.
		inteiros, _ := saldo.QuoRem(consumo, 0)
		dias = int(inteiros.IntPart())
	}
	return &dias
}

// Consumo soma as doses com horário de `de` até `ate`, cada uma na vigência da
// sua prescrição.
func Consumo(prescricoes []agenda.Prescricao, de, ate time.Time) decimal.Decimal {
	total := decimal.Zero
	for d := dataCivil(de); !d.After(dataCivil(ate)); d = d.AddDate(0, 0, 1) {
		for _, p := range prescricoes {
			total = total.Add(consumoNoDia(p, d))
		}
	}
	return total
}

// dataCivil descarta hora e fuso. Sem isso, a noite do paciente já seria o dia
// seguinte em UTC, e a dose do último dia sairia da conta.
func dataCivil(t time.Time) time.Time {
	ano, mes, dia := t.Date()
	return time.Date(ano, mes, dia, 0, 0, 0, 0, time.UTC)
}

func consumoNoDia(p agenda.Prescricao, dia time.Time) decimal.Decimal {
	// O fuso não altera quantas doses o dia tem, só o instante de cada uma.
	doses := len(agenda.DosesDoDia(p, dia, time.UTC))
	if p.Tipo == agenda.Variavel && doses > 0 {
		return p.ReferenciaDia
	}
	return p.Quantidade.Mul(decimal.NewFromInt(int64(doses)))
}

// noMinimo compara o saldo com `saldo_minimo_doses` vezes a dose só se
// necessário. Com mais de uma prescrição, vale a dose maior. Sem mínimo
// cadastrado, avisa quando zera: esse remédio não tem dias para prever.
func noMinimo(saldo decimal.Decimal, r repository.Remedio, emVigor []agenda.Prescricao) bool {
	doses := decimal.Zero
	if r.SaldoMinimoDoses != nil {
		doses = decimal.NewFromInt32(*r.SaldoMinimoDoses)
	}
	for _, p := range emVigor {
		if p.Tipo == agenda.SeNecessario && saldo.LessThanOrEqual(p.Quantidade.Mul(doses)) {
			return true
		}
	}
	return false
}
