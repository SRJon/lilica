package agenda

import (
	"reflect"
	"testing"
	"time"

	"github.com/shopspring/decimal"

	"github.com/SRJon/lilica/backend/internal/repository"
)

func TestDeLinha(t *testing.T) {
	inicio := time.Date(2026, time.March, 2, 0, 0, 0, 0, time.UTC)
	quantidade, referencia := decimal.RequireFromString("1.5"), decimal.NewFromInt(3)
	intervalo, maximo := int32(90), int32(4)
	linha := repository.Prescricao{
		Tipo: "fixa", Quantidade: &quantidade, ReferenciaDia: &referencia, Horarios: []string{"08:00", "20:30"},
		DiasSemana: []int16{0, 6}, Inicio: inicio, Fim: &inicio, EncerradaEm: &inicio,
		IntervaloMinimoMin: &intervalo, MaximoDia: &maximo,
	}
	p, err := DeLinha(linha)
	if err != nil {
		t.Fatal(err)
	}
	esperada := Prescricao{
		Tipo: Fixa, Quantidade: quantidade, ReferenciaDia: referencia, Horarios: []Horario{{8, 0}, {20, 30}},
		DiasSemana: []time.Weekday{time.Sunday, time.Saturday}, Inicio: inicio, Fim: &inicio, EncerradaEm: &inicio,
		IntervaloMinimo: 90 * time.Minute, MaximoDia: 4,
	}
	if !reflect.DeepEqual(p, esperada) {
		t.Errorf("prescrição = %+v\nesperada %+v", p, esperada)
	}

	// Lista vazia deixa o primeiro dia sem dose, e nulo mantém os horários.
	linha.HorariosPrimeiroDia = []string{}
	if p, _ := DeLinha(linha); p.HorariosPrimeiroDia == nil {
		t.Error("a lista vazia virou nula")
	}
	linha.Horarios = []string{"8h"}
	if _, err := DeLinha(linha); err == nil {
		t.Error("aceitou horário fora do formato")
	}
}
