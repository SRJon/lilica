package agenda

import (
	"fmt"
	"time"

	"github.com/SRJon/lilica/backend/internal/repository"
)

// DeLinha converte a linha da tabela na regra que este pacote calcula.
func DeLinha(l repository.Prescricao) (Prescricao, error) {
	horarios, err := lerHorarios(l.Horarios)
	if err != nil {
		return Prescricao{}, err
	}
	primeiroDia, err := lerHorarios(l.HorariosPrimeiroDia)
	if err != nil {
		return Prescricao{}, err
	}
	p := Prescricao{
		Tipo: Tipo(l.Tipo), Horarios: horarios, HorariosPrimeiroDia: primeiroDia,
		Inicio: l.Inicio, Fim: l.Fim, EncerradaEm: l.EncerradaEm,
	}
	for _, d := range l.DiasSemana {
		p.DiasSemana = append(p.DiasSemana, time.Weekday(d))
	}
	if l.Quantidade != nil {
		p.Quantidade = *l.Quantidade
	}
	if l.IntervaloMinimoMin != nil {
		p.IntervaloMinimo = time.Duration(*l.IntervaloMinimoMin) * time.Minute
	}
	if l.MaximoDia != nil {
		p.MaximoDia = int(*l.MaximoDia)
	}
	if l.ReferenciaDia != nil {
		p.ReferenciaDia = *l.ReferenciaDia
	}
	return p, nil
}

// lerHorarios mantém a diferença entre nulo e lista vazia, que decide o
// primeiro dia.
func lerHorarios(textos []string) ([]Horario, error) {
	if textos == nil {
		return nil, nil
	}
	horarios := make([]Horario, 0, len(textos))
	for _, texto := range textos {
		hora, err := time.Parse("15:04", texto)
		if err != nil {
			return nil, fmt.Errorf("ler o horário da prescrição: %w", err)
		}
		horarios = append(horarios, Horario{Hora: hora.Hour(), Minuto: hora.Minute()})
	}
	return horarios, nil
}
