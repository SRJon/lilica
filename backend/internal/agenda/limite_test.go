package agenda

import (
	"testing"
	"time"
)

func seNecessario(intervalo time.Duration, maximo int) Prescricao {
	return Prescricao{Tipo: SeNecessario, IntervaloMinimo: intervalo, MaximoDia: maximo}
}

func conferirLimite(t *testing.T, p Prescricao, dadas []time.Time, nova time.Time, esperado bool) {
	t.Helper()
	if obtido := ForaDoLimite(p, dadas, nova, fuso); obtido != esperado {
		t.Errorf("ForaDoLimite(%v, nova %v) = %v, esperado %v", dadas, nova, obtido, esperado)
	}
}

// RF-22
func TestPrimeiraDose(t *testing.T) {
	conferirLimite(t, seNecessario(6*time.Hour, 3), nil, hora(3, 8, 0), false)
}

// RF-22
func TestIntervaloExato(t *testing.T) {
	conferirLimite(t, seNecessario(6*time.Hour, 0), []time.Time{hora(3, 8, 0)}, hora(3, 14, 0), false)
}

// RF-22
func TestIntervaloCurto(t *testing.T) {
	p := seNecessario(6*time.Hour, 0)
	conferirLimite(t, p, []time.Time{hora(3, 8, 0)}, hora(3, 13, 59), true)
	// O intervalo não recomeça na virada do dia.
	conferirLimite(t, p, []time.Time{hora(3, 22, 0)}, hora(4, 3, 59), true)
	// A dose próxima conta em qualquer posição da lista.
	conferirLimite(t, p, []time.Time{hora(3, 8, 0), hora(2, 8, 0)}, hora(3, 13, 59), true)
}

// RF-31: a fila entrega a dose das 10h depois de a das 14h já estar gravada.
func TestChegouAtrasada(t *testing.T) {
	p := seNecessario(6*time.Hour, 0)
	dadas := []time.Time{hora(3, 14, 0)}
	conferirLimite(t, p, dadas, hora(3, 10, 0), true)
	conferirLimite(t, p, dadas, hora(3, 8, 0), false)
}

// RF-22
func TestMaximoDoDia(t *testing.T) {
	p := seNecessario(0, 3)
	dadas := []time.Time{hora(3, 6, 0), hora(3, 10, 0), hora(3, 14, 0)}
	conferirLimite(t, p, dadas[:2], hora(3, 18, 0), false)
	conferirLimite(t, p, dadas, hora(3, 18, 0), true)
	// RF-31: a dose atrasada também conta as que têm hora posterior.
	conferirLimite(t, p, dadas, hora(3, 5, 0), true)
}

// RF-22: 21h30 e 23h em UTC-3 já são o dia seguinte em UTC.
func TestViradaDoDia(t *testing.T) {
	p := seNecessario(0, 2)
	dadas := []time.Time{hora(3, 20, 0).UTC(), hora(3, 21, 30).UTC()}
	conferirLimite(t, p, dadas, hora(3, 23, 0).UTC(), true)
	conferirLimite(t, p, dadas, hora(4, 0, 30).UTC(), false)
}

// RF-22: coluna nula no banco chega como zero e não limita.
func TestSemLimite(t *testing.T) {
	dadas := []time.Time{hora(3, 8, 0), hora(3, 8, 1)}
	conferirLimite(t, seNecessario(0, 0), dadas, hora(3, 8, 2), false)
}
