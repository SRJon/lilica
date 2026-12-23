package agenda

import (
	"testing"
	"time"
)

func fusoDe(t *testing.T, nome string) *time.Location {
	t.Helper()
	fuso, err := time.LoadLocation(nome)
	if err != nil {
		t.Fatal(err)
	}
	return fuso
}

func TestDia(t *testing.T) {
	saoPaulo, toquio := fusoDe(t, "America/Sao_Paulo"), fusoDe(t, "Asia/Tokyo")
	casos := map[string]struct {
		instante time.Time
		fuso     *time.Location
		dia      int
	}{
		"23h59 em São Paulo já é amanhã em UTC": {time.Date(2026, time.March, 3, 2, 59, 0, 0, time.UTC), saoPaulo, 2},
		"meia-noite em São Paulo":               {time.Date(2026, time.March, 3, 3, 0, 0, 0, time.UTC), saoPaulo, 3},
		"meia-noite em Tóquio é ontem em UTC":   {time.Date(2026, time.March, 2, 15, 0, 0, 0, time.UTC), toquio, 3},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			// Igualdade estrita: a data civil sai sempre à meia-noite em UTC.
			if quer, saiu := time.Date(2026, time.March, caso.dia, 0, 0, 0, 0, time.UTC), Dia(caso.instante, caso.fuso); saiu != quer {
				t.Errorf("Dia = %s, esperado %s", saiu, quer)
			}
		})
	}
}

func TestLimites(t *testing.T) {
	novaYork := fusoDe(t, "America/New_York")
	casos := map[string]struct {
		dia   time.Time
		horas int
	}{
		"dia comum":       {time.Date(2026, time.March, 7, 0, 0, 0, 0, time.UTC), 24},
		"começa o verão":  {time.Date(2026, time.March, 8, 0, 0, 0, 0, time.UTC), 23},
		"termina o verão": {time.Date(2026, time.November, 1, 0, 0, 0, 0, time.UTC), 25},
	}
	for nome, caso := range casos {
		t.Run(nome, func(t *testing.T) {
			inicio, fim := Limites(caso.dia, novaYork)
			if saiu := inicio.In(novaYork).Format("2006-01-02 15:04"); saiu != caso.dia.Format(time.DateOnly)+" 00:00" {
				t.Errorf("início = %s, esperado a meia-noite de %s", saiu, caso.dia.Format(time.DateOnly))
			}
			if saiu := fim.Sub(inicio); saiu != time.Duration(caso.horas)*time.Hour {
				t.Errorf("o dia tem %s, esperado %d horas", saiu, caso.horas)
			}
		})
	}
}
