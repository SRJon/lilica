// Package agenda calcula as doses previstas a partir da prescrição.
// As funções são puras: nenhuma dose futura é gravada.
package agenda

import (
	"slices"
	"time"

	"github.com/shopspring/decimal"
)

type Tipo string

const (
	Fixa         Tipo = "fixa"
	Variavel     Tipo = "variavel"
	SeNecessario Tipo = "se_necessario"
)

// Horario é a hora de parede no fuso do paciente.
type Horario struct {
	Hora, Minuto int
}

// Prescricao tem os campos da tabela `prescricoes` que decidem horário,
// vigência, consumo e limite.
type Prescricao struct {
	Tipo       Tipo
	Quantidade decimal.Decimal
	Horarios   []Horario
	// HorariosPrimeiroDia substitui Horarios no dia de Inicio. Nil mantém
	// Horarios; lista vazia deixa o primeiro dia sem dose.
	HorariosPrimeiroDia []Horario
	DiasSemana          []time.Weekday
	// Inicio e Fim são datas civis: valem o ano, o mês e o dia do valor, sem
	// conversão de fuso. Fim é o último dia com dose, e nil não tem fim.
	Inicio time.Time
	Fim    *time.Time
	// EncerradaEm é o instante da troca com `comecar_agora`.
	EncerradaEm     *time.Time
	IntervaloMinimo time.Duration
	MaximoDia       int
	ReferenciaDia   decimal.Decimal
}

// DosesDoDia devolve as doses que a prescrição gera no dia, em ordem de hora.
// `dia` é uma data civil do paciente, como Inicio. Quem parte de um instante
// converte antes, com Dia.
func DosesDoDia(p Prescricao, dia time.Time, fuso *time.Location) []time.Time {
	if p.EncerradaEm != nil && !dataCivil(dia).Before(Dia(*p.EncerradaEm, fuso)) {
		return nil
	}
	return previstas(p, dia, fuso)
}

// DoseExiste diz se a prescrição previa uma dose naquele instante. No dia do
// encerramento ela ainda aceita os horários antigos, porque a dose pode ter
// sido dada antes da troca e chegar depois.
func DoseExiste(p Prescricao, prevista time.Time, fuso *time.Location) bool {
	dia := prevista.In(fuso)
	if p.EncerradaEm != nil && dataCivil(dia).After(Dia(*p.EncerradaEm, fuso)) {
		return false
	}
	return slices.ContainsFunc(previstas(p, dia, fuso), prevista.Equal)
}

// ConsumoDiario devolve o consumo médio por dia. A divisão por 7 trunca na
// 16ª casa: arredondar para cima tiraria um dia da previsão de término.
func ConsumoDiario(p Prescricao) decimal.Decimal {
	var porDia decimal.Decimal
	switch p.Tipo {
	case SeNecessario:
		return decimal.Zero
	case Variavel:
		porDia = p.ReferenciaDia
	default:
		porDia = p.Quantidade.Mul(decimal.NewFromInt(int64(len(p.Horarios))))
	}
	porSemana := porDia.Mul(decimal.NewFromInt(int64(len(p.DiasSemana))))
	media, _ := porSemana.QuoRem(decimal.NewFromInt(7), 16)
	return media
}

// previstas ignora EncerradaEm, que cada função pública trata a seu modo.
func previstas(p Prescricao, dia time.Time, fuso *time.Location) []time.Time {
	data, inicio := dataCivil(dia), dataCivil(p.Inicio)
	if p.Tipo == SeNecessario || data.Before(inicio) ||
		(p.Fim != nil && data.After(dataCivil(*p.Fim))) ||
		!slices.Contains(p.DiasSemana, data.Weekday()) {
		return nil
	}
	horarios := p.Horarios
	if data.Equal(inicio) && p.HorariosPrimeiroDia != nil {
		horarios = p.HorariosPrimeiroDia
	}
	doses := make([]time.Time, 0, len(horarios))
	for _, h := range horarios {
		doses = append(doses, time.Date(data.Year(), data.Month(), data.Day(), h.Hora, h.Minuto, 0, 0, fuso))
	}
	slices.SortFunc(doses, time.Time.Compare)
	return doses
}
